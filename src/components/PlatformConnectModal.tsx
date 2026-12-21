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
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#020617]/78 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-white/80 bg-white text-[#0F172A] shadow-[0_24px_64px_rgba(0,0,0,0.68)] sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 bg-gradient-to-r from-[#0A162E] via-[#132247] to-[#2B1248] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <PlatformIcon platform={platform.id} size="md" />
            <div>
              <h2
                id="connect-modal-title"
                className="font-display text-lg font-extrabold text-white"
              >
                {isFacebookOAuth && isConnected
                  ? 'Manage Facebook Page'
                  : isExpired
                    ? `Reconnect ${platform.name}`
                    : `Connect ${platform.name}`}
              </h2>
              <p className="text-xs text-slate-300">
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
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:bg-white/20 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-6">

        {isYouTubeOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-[#334155]">
              <div className="flex items-center gap-2 font-semibold text-[#0A162E]">
                <ShieldCheck className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                Connect Your YouTube Channel
              </div>
              <p className="mt-1 text-[#475569]">
                Sign in with Google to authorize your YouTube channel for uploading Videos and Shorts, setting custom thumbnails, scheduling posts, and live streaming.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Upload standard Videos &amp; vertical YouTube Shorts</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Set titles, descriptions, thumbnails, and publish schedules</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Go live directly from JEENEX LIVE Studio</span>
              </div>
            </div>

            {customerErrorNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{customerErrorNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{oauthError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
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
            <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-[#334155]">
              <div className="flex items-center gap-2 font-semibold text-[#0A162E]">
                <ShieldCheck className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                Select a Facebook Page
              </div>
              <p className="mt-1 text-[#475569]">
                Sign in with Facebook and select the Page you manage. Videos, Reels, and Live streams publish directly to your chosen Facebook Page.
              </p>
            </div>

            {isLoadingFacebookPages ? (
              <div className="flex items-center gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#475569]">
                <Loader2 className="h-4 w-4 animate-spin text-[#FF6A00]" />
                Loading your Facebook Pages...
              </div>
            ) : facebookPages.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#0A162E]">
                    Your Facebook Pages ({facebookPages.length})
                  </p>
                  {onVerifyFacebookPermissions && (
                    <button
                      type="button"
                      onClick={() => void onVerifyFacebookPermissions()}
                      disabled={isVerifyingFacebookPermissions}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0A162E] hover:text-[#FF6A00] hover:underline disabled:opacity-60 cursor-pointer"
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
                            ? 'border-[#FF6A00] bg-orange-50'
                            : 'border-[#E2E8F0] bg-white'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {page.pictureUrl ? (
                            <img
                              src={page.pictureUrl}
                              alt={page.pageName}
                              className="h-8 w-8 rounded-full object-cover shrink-0 bg-slate-100"
                            />
                          ) : (
                            <PlatformIcon platform="facebook" size="sm" />
                          )}
                          <p className="truncate font-semibold text-[#0A162E]">
                            {page.pageName}
                          </p>
                        </div>

                        {page.isSelected ? (
                          <span className="shrink-0 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-bold text-emerald-700">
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
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{customerErrorNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{oauthError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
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
            <div className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-[#334155]">
              <div className="flex items-center gap-2 font-semibold text-[#0A162E]">
                <ShieldCheck className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                Instagram Professional Account
              </div>
              <p className="mt-1 text-[#475569]">
                Sign in with Instagram to authorize your{' '}
                <strong className="font-semibold text-[#0A162E]">Business</strong> or{' '}
                <strong className="font-semibold text-[#0A162E]">Creator</strong> account for automatic Instagram Reels publishing.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs text-[#334155]">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Connect your Instagram Business or Creator handle</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                <span>Publish vertical Reels directly from your device video</span>
              </div>
            </div>

            {customerErrorNote && !oauthError && (
              <div
                role="status"
                className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <span>{customerErrorNote}</span>
                </div>
                {isInstagramStateError && (
                  <p className="pl-6 text-[11px] text-amber-700">
                    Tip: Tap Retry Instagram Connection below to generate a fresh OAuth session and complete login in the same browser window.
                  </p>
                )}
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{oauthError}</span>
              </div>
            )}

            {isInstagramUrlBlockedError && instagramRedirectUriHint && (
              <div className="space-y-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-[11px] leading-relaxed text-[#334155]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0A162E]">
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
                    className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] bg-white px-2 py-1 text-[11px] font-semibold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedRedirectUri ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" aria-hidden="true" />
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
                <code className="block break-all rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#0A162E]">
                  {instagramRedirectUriHint}
                </code>
                <p className="text-[#475569]">
                  In Meta App Dashboard → <strong className="text-[#0A162E]">Facebook Login for Business → Settings</strong>, enable <strong className="text-[#0A162E]">Client OAuth Login</strong> &amp; <strong className="text-[#0A162E]">Web OAuth Login</strong>, add this exact URL to <strong className="text-[#0A162E]">Valid OAuth Redirect URIs</strong>, and add its domain under <strong className="text-[#0A162E]">App Settings → Basic → App Domains</strong>.
                </p>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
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
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 text-xs leading-relaxed text-[#475569]">
              <div className="flex items-center gap-2 font-semibold text-[#0A162E]">
                <ShieldCheck className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                Studio Preview Mode
              </div>
              <p className="mt-1">
                {`Link a preview ${platform.name} destination while OAuth environment variables are unconfigured.`}
              </p>
            </div>

            <div>
              <label
                htmlFor="platform-handle-input"
                className="block text-xs font-semibold text-[#0A162E]"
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
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0A162E] hover:bg-slate-50 cursor-pointer"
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
    </div>
  );
}
