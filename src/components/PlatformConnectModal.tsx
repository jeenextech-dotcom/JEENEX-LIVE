import {FormEvent, useEffect, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {getFacebookPermissionSummary} from '../services/platformConnectionSync';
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

function hasActionableStatusNote(note?: string): boolean {
  if (!note || note.startsWith('Connect via official')) return false;
  const lower = note.toLowerCase();
  return (
    lower.includes('missing') ||
    lower.includes('without') ||
    lower.includes('requires') ||
    lower.includes('discovery only') ||
    lower.includes('did not confirm') ||
    lower.includes('granular_scopes') ||
    lower.includes('create_content') ||
    lower.includes('invalid')
  );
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
  const [selectedFacebookMode, setSelectedFacebookMode] =
    useState<FacebookOAuthScopeMode>('config');
  const [hasUserPickedFbMode, setHasUserPickedFbMode] = useState(false);

  useEffect(() => {
    if (hasUserPickedFbMode || !backendCapabilities) return;
    if (backendCapabilities.facebookLoginConfigIdEnabled) {
      setSelectedFacebookMode('config');
    } else if (backendCapabilities.facebookCustomScopesConfigured) {
      const scopes = backendCapabilities.effectiveFacebookScopes;
      if (scopes.includes('publish_video')) {
        setSelectedFacebookMode('full');
      } else if (scopes.includes('pages_manage_posts')) {
        setSelectedFacebookMode('publishing');
      } else {
        setSelectedFacebookMode('discovery');
      }
    } else {
      setSelectedFacebookMode('discovery');
    }
  }, [backendCapabilities, hasUserPickedFbMode]);

  if (!platform) return null;

  const isInstagramOAuth = platform.id === 'instagram';
  const isYouTubeOAuth = platform.id === 'youtube';
  const isFacebookOAuth = platform.id === 'facebook';

  const platformStatusNote =
    platform.note &&
    !platform.note.startsWith('Connect via official') &&
    (platform.status !== 'connected' || hasActionableStatusNote(platform.note))
      ? platform.note
      : null;

  const businessConfigEnabled = Boolean(
    backendCapabilities?.facebookLoginConfigIdEnabled ||
      platform.facebookCapabilities?.businessConfigIdEnabled
  );
  const businessConfigConflict = Boolean(
    backendCapabilities?.facebookConfigIdConflict
  );
  const fbPermSummary = isFacebookOAuth
    ? getFacebookPermissionSummary(platform, {businessConfigEnabled})
    : null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = handleInput.trim();
    if (!cleaned) return;
    onConfirmConnect(platform.id, cleaned);
  };

  const handleStartOAuth = async (
    target: 'instagram' | 'youtube' | 'facebook',
    facebookScopeMode?: FacebookOAuthScopeMode
  ) => {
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
      setOauthError(`${label} OAuth handler is unavailable.`);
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
            )(facebookScopeMode)
          : await (starter as () => Promise<string | null>)();
      if (errorMessage) {
        setOauthError(errorMessage);
        setIsStartingOAuth(false);
      }
    } catch (error) {
      setOauthError(
        error instanceof Error
          ? error.message
          : `Unable to start ${label} authorization.`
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
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <PlatformIcon platform={platform.id} size="md" />
            <div>
              <h2
                id="connect-modal-title"
                className="font-display text-lg font-bold text-[#0A1E4D]"
              >
                {isFacebookOAuth && platform.status === 'connected'
                  ? 'Manage Facebook Page'
                  : `Connect ${platform.name}`}
              </h2>
              <p className="text-xs text-slate-500">
                {isYouTubeOAuth
                  ? 'Official Google OAuth 2.0 · YouTube Data API v3'
                  : isFacebookOAuth
                    ? 'Official Meta OAuth · Facebook Login for Business & Pages API'
                    : isInstagramOAuth
                      ? 'Official Meta Instagram API with Unified Login'
                      : 'Official OAuth connection flow'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connection dialog"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isYouTubeOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs leading-relaxed text-slate-700">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Authorize Your YouTube Channel
              </div>
              <p className="mt-1">
                Sign in with Google to authorize direct video &amp; Shorts uploads from your browser to YouTube, custom thumbnails, and encrypted offline refresh tokens.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-800">
                Requested Google YouTube OAuth Scopes:
              </p>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    youtube.upload
                  </code>{' '}
                  — Resumable video, Shorts &amp; custom thumbnail uploads
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    youtube.readonly
                  </code>{' '}
                  — Read your channel title, handle &amp; upload status
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    youtube.force-ssl
                  </code>{' '}
                  — Manage YouTube video metadata &amp; scheduled publish settings
                </span>
              </div>
            </div>

            {platformStatusNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{platformStatusNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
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
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('youtube')}
                disabled={isStartingOAuth}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : (
                  <>
                    Continue with YouTube
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : isFacebookOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs leading-relaxed text-slate-700">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Facebook Page Required
              </div>
              <p className="mt-1">
                Sign in with Meta to connect a <strong className="font-semibold">Facebook Page</strong> you manage. Video and Reels uploads publish directly to your selected Page; personal Facebook Profiles are not supported by Meta&apos;s publishing API.
              </p>
            </div>

            {businessConfigConflict && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>
                  <strong className="font-semibold">Meta Config ID Conflict:</strong>{' '}
                  Backend <code className="font-mono text-[11px]">FACEBOOK_LOGIN_CONFIG_ID</code> is set to the same ID as <code className="font-mono text-[11px]">META_LOGIN_CONFIG_ID</code> (Instagram Unified Login). Create a separate Facebook Login for Business configuration for Facebook Pages in Meta App Dashboard.
                </span>
              </div>
            )}

            {!isLoadingBackendCapabilities && backendCapabilities && !businessConfigConflict && (
              <div
                className={`rounded-xl border p-3 text-xs leading-relaxed ${
                  businessConfigEnabled
                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                    : 'border-amber-200 bg-amber-50/80 text-amber-950'
                }`}
              >
                <p className="font-semibold">
                  {businessConfigEnabled
                    ? 'Facebook Login for Business Config Ready'
                    : 'Dedicated Facebook Business Config Pending'}
                </p>
                <p className="mt-0.5">
                  {businessConfigEnabled
                    ? 'Backend will launch Meta Business Login using FACEBOOK_LOGIN_CONFIG_ID and verify actual granted permissions from /me/permissions.'
                    : 'FACEBOOK_LOGIN_CONFIG_ID is not yet set on Render (only Instagram Unified Login exists). Start with Page Discovery Only (pages_show_list) to verify real Page discovery & selection, or grant Page permissions in Meta App Dashboard.'}
                </p>
              </div>
            )}

            {isLoadingFacebookPages ? (
              <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin text-[#0D47A1]" />
                Loading your connected Facebook Pages...
              </div>
            ) : facebookPages.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-slate-200 p-3.5">
                <p className="text-xs font-semibold text-[#0A1E4D]">
                  Select Active Facebook Page ({facebookPages.length})
                </p>
                <div className="max-h-52 space-y-2 overflow-y-auto">
                  {facebookPages.map((page) => {
                    const isBusy = selectingPageId === page.pageId;
                    return (
                      <div
                        key={page.pageId}
                        className={`flex items-center justify-between gap-3 rounded-xl border p-2.5 text-xs ${
                          page.isSelected
                            ? 'border-[#0D47A1] bg-[#0D47A1]/5'
                            : 'border-slate-200 bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {page.pictureUrl ? (
                            <img
                              src={page.pictureUrl}
                              alt={page.pageName}
                              className="h-8 w-8 rounded-full object-cover shrink-0 bg-slate-200"
                            />
                          ) : (
                            <PlatformIcon platform="facebook" size="sm" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900">
                              {page.pageName}
                            </p>
                            <p className="truncate font-mono text-[11px] text-slate-500">
                              ID: {page.pageId}
                            </p>
                          </div>
                        </div>

                        {page.isSelected ? (
                          <span className="shrink-0 rounded-lg bg-[#0D47A1] px-2.5 py-1 text-[11px] font-bold text-white">
                            Active
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={Boolean(selectingPageId)}
                            onClick={() => void handleChooseFacebookPage(page.pageId)}
                            className="shrink-0 rounded-lg bg-[#FF6A00] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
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

            {fbPermSummary?.isConnected && (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold text-[#0A1E4D]">
                    Meta Confirmed Permissions
                  </p>
                  <span
                    className={`font-semibold ${
                      fbPermSummary.canPublishVideos
                        ? 'text-[#0D47A1]'
                        : 'text-amber-800'
                    }`}
                  >
                    {fbPermSummary.capabilityLabel}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600">
                  Granted:{' '}
                  <code className="font-mono text-slate-800">
                    {fbPermSummary.grantedScopes.length > 0
                      ? fbPermSummary.grantedScopes.join(', ')
                      : 'none confirmed'}
                  </code>
                </p>
                {fbPermSummary.missingScopes.length > 0 && (
                  <p className="text-[11px] text-amber-800">
                    Missing / Not Approved:{' '}
                    <code className="font-mono">
                      {fbPermSummary.missingScopes.join(', ')}
                    </code>
                  </p>
                )}
                {fbPermSummary.activePageTasks.length > 0 && (
                  <p className="text-[11px] text-slate-600">
                    Page Tasks:{' '}
                    <code className="font-mono text-slate-800">
                      {fbPermSummary.activePageTasks.join(', ')}
                    </code>
                  </p>
                )}
                {fbPermSummary.granularScopes.length > 0 && (
                  <p className="text-[11px] text-slate-600">
                    Granular Targets:{' '}
                    <code className="font-mono text-slate-800">
                      {fbPermSummary.granularScopes
                        .map(
                          (g) =>
                            `${g.scope}(${g.targetIds.length > 0 ? g.targetIds.join(',') : 'all'})`
                        )
                        .join('; ')}
                    </code>
                  </p>
                )}
                {onVerifyFacebookPermissions && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => void onVerifyFacebookPermissions()}
                      disabled={isVerifyingFacebookPermissions}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-[#0D47A1] hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isVerifyingFacebookPermissions ? 'animate-spin' : ''}`}
                        aria-hidden="true"
                      />
                      {isVerifyingFacebookPermissions
                        ? 'Checking Meta...'
                        : 'Verify Meta Permissions'}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-700">
              <p className="font-semibold text-[#0A1E4D]">
                Select Facebook Login Permission Mode:
              </p>

              {(
                [
                  {
                    mode: 'config' as const,
                    title: businessConfigEnabled
                      ? 'Business Login Config (FACEBOOK_LOGIN_CONFIG_ID) — Recommended'
                      : 'Business Login Config (FACEBOOK_LOGIN_CONFIG_ID)',
                    desc: businessConfigEnabled
                      ? 'Uses your Meta Facebook Login for Business Configuration ID. Select your Facebook Page(s) when Meta prompts for asset access.'
                      : 'Unavailable until FACEBOOK_LOGIN_CONFIG_ID is created in Meta Dashboard',
                    disabled: !businessConfigEnabled || businessConfigConflict,
                  },
                  {
                    mode: 'discovery' as const,
                    title: 'Page Discovery Only (pages_show_list)',
                    desc: businessConfigEnabled
                      ? 'Bypasses FACEBOOK_LOGIN_CONFIG_ID and requests scope=pages_show_list directly — use only if your Meta App supports classic scope login.'
                      : 'Least-privilege fallback — discovers and selects your managed Pages without requesting unapproved publishing scopes',
                    disabled: false,
                  },
                  {
                    mode: 'publishing' as const,
                    title: 'Video & Reels Publishing (No Live Scope)',
                    desc: 'Requests pages_show_list, pages_read_engagement, pages_manage_posts (omits publish_video)',
                    disabled: false,
                  },
                  {
                    mode: 'full' as const,
                    title: 'Full Access + Facebook Live (+ publish_video)',
                    desc: 'Only choose when your Meta App has Manage everything on your Page and Live Video API permissions active',
                    disabled: false,
                  },
                ] as const
              ).map((opt) => {
                const isSelected = selectedFacebookMode === opt.mode;
                return (
                  <label
                    key={opt.mode}
                    className={`flex items-start gap-2.5 rounded-xl border p-2.5 transition-colors ${
                      opt.disabled
                        ? 'border-slate-200 bg-slate-100/70 opacity-60 cursor-not-allowed'
                        : isSelected
                          ? 'border-[#0D47A1] bg-[#0D47A1]/5 cursor-pointer'
                          : 'border-slate-200 bg-white hover:bg-slate-50 cursor-pointer'
                    }`}
                  >
                    <input
                      type="radio"
                      name="facebook-oauth-mode"
                      checked={isSelected}
                      disabled={opt.disabled || isStartingOAuth}
                      onChange={() => {
                        setHasUserPickedFbMode(true);
                        setSelectedFacebookMode(opt.mode);
                      }}
                      className="mt-0.5 h-4 w-4 accent-[#0D47A1]"
                    />
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">{opt.title}</p>
                      <p className="text-[11px] leading-snug text-slate-600">
                        {opt.desc}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>

            {platformStatusNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{platformStatusNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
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
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                {facebookPages.length > 0 ? 'Done' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() =>
                  handleStartOAuth(
                    'facebook',
                    hasUserPickedFbMode || backendCapabilities
                      ? selectedFacebookMode
                      : undefined
                  )
                }
                disabled={
                  isStartingOAuth ||
                  isLoadingBackendCapabilities ||
                  (selectedFacebookMode === 'config' &&
                    Boolean(backendCapabilities) &&
                    (!businessConfigEnabled || businessConfigConflict))
                }
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : facebookPages.length > 0 ? (
                  <>
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    Reconnect / Refresh Pages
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
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs leading-relaxed text-slate-700">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Instagram Professional Account Required
              </div>
              <p className="mt-1">
                You will be redirected to Meta Unified Login to authorize and select your
                Instagram <strong className="font-semibold">Business</strong> or{' '}
                <strong className="font-semibold">Creator</strong> account. Personal
                Instagram accounts cannot publish Reels via the API.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-800">
                Configured Meta Unified Login Permissions:
              </p>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    instagram_basic
                  </code>{' '}
                  — Discover your selected Instagram Business account
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    instagram_content_publish
                  </code>{' '}
                  — Publish scheduled Reels
                </span>
              </div>
            </div>

            {platformStatusNote && !oauthError && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{platformStatusNote}</span>
              </div>
            )}

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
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
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('instagram')}
                disabled={isStartingOAuth}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : (
                  <>
                    Continue with Instagram
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Prototype Sandbox Notice
              </div>
              <p className="mt-1">
                {`Simulates linking your ${platform.name} broadcast destination without real OAuth or external API calls.`}
              </p>
            </div>

            <div>
              <label
                htmlFor="platform-handle-input"
                className="block text-xs font-semibold text-slate-700"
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
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-11 flex-1 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] cursor-pointer"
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
