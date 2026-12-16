import {FormEvent, useEffect, useState} from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  BackendStatusCapabilities,
  FacebookOAuthScopeMode,
  FacebookPublicPageItem,
} from '../services/publishingApiService';
import {PlatformAccount, PlatformId} from '../types/app';
import {PlatformIcon} from './BrandLogo';

interface PlatformConnectModalProps {
  platform: PlatformAccount | null;
  onClose: () => void;
  onConfirmConnect: (platformId: PlatformId, accountHandle: string) => void;
  onStartInstagramOAuth?: () => Promise<string | null>;
  onStartYouTubeOAuth?: () => Promise<string | null>;
  onStartFacebookOAuth?: (scopeMode?: FacebookOAuthScopeMode) => Promise<string | null>;
  facebookPages?: FacebookPublicPageItem[];
  isLoadingFacebookPages?: boolean;
  onSelectFacebookPage?: (pageId: string) => Promise<void>;
  onVerifyFacebookPermissions?: () => Promise<void>;
  isVerifyingFacebookPermissions?: boolean;
  backendCapabilities?: BackendStatusCapabilities | null;
  isLoadingBackendCapabilities?: boolean;
}

const DEFAULT_HANDLE_PLACEHOLDERS: Record<PlatformId, string> = {
  youtube: '@yourchannel',
  facebook: 'Your Facebook Page',
  instagram: '@youraccount',
};

function resolveRecommendedFacebookScopeMode(
  backendCapabilities: BackendStatusCapabilities | null
): FacebookOAuthScopeMode | undefined {
  if (!backendCapabilities) return undefined;
  if (
    backendCapabilities.facebookLoginConfigIdEnabled &&
    !backendCapabilities.facebookConfigIdConflict
  ) {
    return 'config';
  }
  if (backendCapabilities.facebookCustomScopesConfigured) {
    const scopes = backendCapabilities.effectiveFacebookScopes;
    if (scopes.includes('publish_video')) return 'full';
    if (scopes.includes('pages_manage_posts')) return 'publishing';
    return 'discovery';
  }
  return undefined;
}

export function PlatformConnectModal({
  platform,
  onClose,
  onConfirmConnect,
  onStartInstagramOAuth,
  onStartYouTubeOAuth,
  onStartFacebookOAuth,
  facebookPages = [],
  isLoadingFacebookPages = false,
  onSelectFacebookPage,
  onVerifyFacebookPermissions,
  isVerifyingFacebookPermissions = false,
  backendCapabilities = null,
  isLoadingBackendCapabilities = false,
}: PlatformConnectModalProps) {
  const [handleInput, setHandleInput] = useState('');
  const [isStartingOAuth, setIsStartingOAuth] = useState(false);
  const [selectingPageId, setSelectingPageId] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [copiedRedirectUri, setCopiedRedirectUri] = useState(false);

  useEffect(() => {
    setOauthError(null);
    setIsStartingOAuth(false);
    setSelectingPageId(null);
    setHandleInput('');
    setCopiedRedirectUri(false);
  }, [platform?.id, platform === null]);

  if (!platform) return null;

  const isInstagramOAuth = platform.id === 'instagram';
  const isYouTubeOAuth = platform.id === 'youtube';
  const isFacebookOAuth = platform.id === 'facebook';
  const isConnected = platform.status === 'connected';
  const isExpired = Boolean(platform.isExpired);

  const customerErrorNote =
    !isConnected &&
    platform.note &&
    !platform.note.startsWith('Connect ') &&
    !platform.note.startsWith('Subject to ') &&
    !platform.note.startsWith('Instagram API with Unified Login is configured')
      ? platform.note
      : null;

  const activeInstagramError = oauthError ?? customerErrorNote;
  const isInstagramStateError = Boolean(
    activeInstagramError &&
      (activeInstagramError.includes('OAUTH_STATE_MISSING') ||
        activeInstagramError.includes('OAUTH_STATE_EXPIRED') ||
        activeInstagramError.includes('INVALID_OAUTH_STATE') ||
        activeInstagramError.includes('OAUTH_CSRF_MISMATCH'))
  );
  const isInstagramUrlBlockedError = Boolean(
    activeInstagramError &&
      /url blocked|not whitelisted|valid oauth redirect uris|redirect_uri/i.test(
        activeInstagramError
      )
  );
  const instagramRedirectUriHint = backendCapabilities?.instagramRedirectUri ?? null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = handleInput.trim();
    if (!cleaned) return;
    onConfirmConnect(platform.id, cleaned);
  };

  const handleStartOAuth = async (target: 'instagram' | 'youtube' | 'facebook') => {
    const starter =
      target === 'youtube'
        ? onStartYouTubeOAuth
        : target === 'facebook'
          ? onStartFacebookOAuth
          : onStartInstagramOAuth;
    const label =
      target === 'youtube'
        ? 'YouTube'
        : target === 'facebook'
          ? 'Facebook'
          : 'Instagram';
    if (!starter) {
      setOauthError(`${label} connection is unavailable right now.`);
      return;
    }
    setOauthError(null);
    setIsStartingOAuth(true);
    try {
      const errorMessage =
        target === 'facebook'
          ? await (
              starter as (
                scopeMode?: FacebookOAuthScopeMode
              ) => Promise<string | null>
            )(resolveRecommendedFacebookScopeMode(backendCapabilities))
          : await (starter as () => Promise<string | null>)();
      if (errorMessage) {
        setOauthError(errorMessage);
        setIsStartingOAuth(false);
      }
    } catch (error) {
      setOauthError(
        error instanceof Error
          ? error.message
          : `Unable to start ${label} connection.`
      );
      setIsStartingOAuth(false);
    }
  };

  const handleChooseFacebookPage = async (pageId: string) => {
    if (!onSelectFacebookPage || selectingPageId) return;
    setOauthError(null);
    setSelectingPageId(pageId);
    try {
      await onSelectFacebookPage(pageId);
    } catch (error) {
      setOauthError(
        error instanceof Error
          ? error.message
          : 'Unable to switch active Facebook Page.'
      );
    } finally {
      setSelectingPageId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div className="studio-glass max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <PlatformIcon platform={platform.id} size="md" />
            <div>
              <h2
                id="connect-modal-title"
                className="font-display text-lg font-bold text-white"
              >
                {isFacebookOAuth && isConnected
                  ? 'Manage Facebook Page'
                  : isExpired
                    ? `Reconnect ${platform.name}`
                    : `Connect ${platform.name}`}
              </h2>
              <p className="text-xs text-slate-400">
                {isYouTubeOAuth
                  ? 'YouTube Channel Authorization'
                  : isFacebookOAuth
                    ? 'Facebook Page Authorization'
                    : isInstagramOAuth
                      ? 'Instagram Professional Account'
                      : 'Account Connection'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connection dialog"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isYouTubeOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/10 p-3.5 text-xs leading-relaxed text-slate-200">
              <div className="flex items-center gap-2 font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                Connect Your YouTube Channel
              </div>
              <p className="mt-1 text-slate-300">
                Sign in with Google to authorize your YouTube channel for uploading Videos and Shorts, setting custom thumbnails, scheduling posts, and live streaming.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-white/10 bg-[#050D22]/75 p-3.5 text-xs text-slate-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>Upload standard Videos &amp; vertical YouTube Shorts</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>Set titles, descriptions, thumbnails, and publish schedules</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>Go live directly from JEENEX LIVE Studio</span>
              </div>
            </div>

            {customerErrorNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs text-amber-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{customerErrorNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 p-3 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{oauthError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('youtube')}
                disabled={isStartingOAuth}
                className="btn-studio-orange inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : (
                  <>
                    {isExpired ? 'Reconnect YouTube' : 'Continue with YouTube'}
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : isFacebookOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/10 p-3.5 text-xs leading-relaxed text-slate-200">
              <div className="flex items-center gap-2 font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                Select a Facebook Page
              </div>
              <p className="mt-1 text-slate-300">
                Sign in with Facebook and select the Page you manage. Videos, Reels, and Live streams publish directly to your chosen Facebook Page.
              </p>
            </div>

            {isLoadingFacebookPages ? (
              <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#050D22]/75 p-3.5 text-xs text-slate-300">
                <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
                Loading your Facebook Pages...
              </div>
            ) : facebookPages.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-white/15 bg-[#050D22]/75 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-white">
                    Your Facebook Pages ({facebookPages.length})
                  </p>
                  {onVerifyFacebookPermissions && (
                    <button
                      type="button"
                      onClick={() => void onVerifyFacebookPermissions()}
                      disabled={isVerifyingFacebookPermissions}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-cyan-300 hover:underline disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isVerifyingFacebookPermissions ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      {isVerifyingFacebookPermissions ? 'Refreshing...' : 'Refresh'}
                    </button>
                  )}
                </div>
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {facebookPages.map((page) => {
                    const isBusy = selectingPageId === page.pageId;
                    return (
                      <div
                        key={page.pageId}
                        className={`flex items-center justify-between gap-3 rounded-xl border p-2.5 text-xs ${
                          page.isSelected
                            ? 'border-cyan-400/50 bg-cyan-500/15'
                            : 'border-white/10 bg-[#040B1D]/70'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {page.pictureUrl ? (
                            <img
                              src={page.pictureUrl}
                              alt={page.pageName}
                              className="h-8 w-8 rounded-full object-cover shrink-0 bg-[#040B1D]"
                            />
                          ) : (
                            <PlatformIcon platform="facebook" size="sm" />
                          )}
                          <p className="truncate font-semibold text-white">
                            {page.pageName}
                          </p>
                        </div>

                        {page.isSelected ? (
                          <span className="shrink-0 rounded-lg bg-emerald-500/25 border border-emerald-400/40 px-2.5 py-1 text-[11px] font-bold text-emerald-200">
                            Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(selectingPageId)}
                            onClick={() => void handleChooseFacebookPage(page.pageId)}
                            className="btn-studio-orange shrink-0 rounded-lg px-3 py-1.5 text-[11px] font-bold disabled:opacity-60 cursor-pointer"
                          >
                            {isBusy ? 'Switching...' : 'Select'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {customerErrorNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs text-amber-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{customerErrorNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 p-3 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{oauthError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                {facebookPages.length > 0 ? 'Done' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('facebook')}
                disabled={isStartingOAuth || isLoadingBackendCapabilities}
                className="btn-studio-orange inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : facebookPages.length > 0 || isExpired ? (
                  <>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Reconnect Facebook
                  </>
                ) : (
                  <>
                    Continue with Facebook
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : isInstagramOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/10 p-3.5 text-xs leading-relaxed text-slate-200">
              <div className="flex items-center gap-2 font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                Instagram Professional Account
              </div>
              <p className="mt-1 text-slate-300">
                Sign in with Instagram to authorize your{' '}
                <strong className="font-semibold text-white">Business</strong> or{' '}
                <strong className="font-semibold text-white">Creator</strong> account for automatic Instagram Reels publishing.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-white/10 bg-[#050D22]/75 p-3.5 text-xs text-slate-300">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>Connect your Instagram Business or Creator handle</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>Publish vertical Reels directly from your device video</span>
              </div>
            </div>

            {customerErrorNote && !oauthError && (
              <div
                role="status"
                className="space-y-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                  <span>{customerErrorNote}</span>
                </div>
                {isInstagramStateError && (
                  <p className="pl-6 text-[11px] text-amber-100/90">
                    Tip: Tap Retry Instagram Connection below to generate a fresh OAuth session and complete login in the same browser window.
                  </p>
                )}
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 p-3 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{oauthError}</span>
              </div>
            )}

            {isInstagramUrlBlockedError && instagramRedirectUriHint && (
              <div className="space-y-2 rounded-xl border border-cyan-400/35 bg-[#050D22]/90 p-3 text-[11px] leading-relaxed text-slate-200">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-cyan-200">
                    Instagram Valid OAuth Redirect URI
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(instagramRedirectUriHint)
                        .then(() => {
                          setCopiedRedirectUri(true);
                          window.setTimeout(() => setCopiedRedirectUri(false), 2000);
                        })
                        .catch(() => undefined);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-2 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
                  >
                    {copiedRedirectUri ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-300" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" aria-hidden="true" />
                        Copy URI
                      </>
                    )}
                  </button>
                </div>
                <code className="block break-all rounded-lg border border-white/10 bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-cyan-100">
                  {instagramRedirectUriHint}
                </code>
                <p className="text-slate-300">
                  In Meta App Dashboard → <strong className="text-white">Facebook Login for Business → Settings</strong>, enable <strong className="text-white">Client OAuth Login</strong> &amp; <strong className="text-white">Web OAuth Login</strong>, add this exact URL to <strong className="text-white">Valid OAuth Redirect URIs</strong>, and add its domain under <strong className="text-white">App Settings → Basic → App Domains</strong>.
                </p>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('instagram')}
                disabled={isStartingOAuth}
                className="btn-studio-orange inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : isInstagramStateError || Boolean(customerErrorNote) ? (
                  <>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Retry Instagram Connection
                  </>
                ) : (
                  <>
                    {isExpired ? 'Reconnect Instagram' : 'Continue with Instagram'}
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="rounded-xl border border-white/10 bg-[#050D22]/75 p-3.5 text-xs leading-relaxed text-slate-300">
              <div className="flex items-center gap-2 font-semibold text-white">
                <ShieldCheck className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                Studio Preview Mode
              </div>
              <p className="mt-1">
                {`Link a preview ${platform.name} destination while OAuth environment variables are unconfigured.`}
              </p>
            </div>

            <div>
              <label
                htmlFor="platform-handle-input"
                className="block text-xs font-semibold text-slate-200"
              >
                {platform.name} Channel or Page Handle
              </label>
              <input
                id="platform-handle-input"
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(e.target.value)}
                placeholder={DEFAULT_HANDLE_PLACEHOLDERS[platform.id]}
                maxLength={48}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn-studio-orange h-11 flex-1 rounded-xl px-4 text-sm font-bold cursor-pointer"
              >
                Confirm Connect
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
