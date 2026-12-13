import {FormEvent, useState} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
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
}

const DEFAULT_HANDLE_PLACEHOLDERS: Record<PlatformId, string> = {
  youtube: '@yourchannel',
  facebook: 'Your Facebook Page',
  instagram: '@youraccount',
};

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
}: PlatformConnectModalProps) {
  const [handleInput, setHandleInput] = useState('');
  const [isStartingOAuth, setIsStartingOAuth] = useState(false);
  const [selectingPageId, setSelectingPageId] = useState<string | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);

  if (!platform) return null;

  const isInstagramOAuth = platform.id === 'instagram';
  const isYouTubeOAuth = platform.id === 'youtube';
  const isFacebookOAuth = platform.id === 'facebook';

  const platformStatusNote =
    platform.note &&
    !platform.note.startsWith('Connect via official') &&
    (platform.status !== 'connected' ||
      platform.note.toLowerCase().includes('missing') ||
      platform.note.toLowerCase().includes('without'))
      ? platform.note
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
                    ? 'Official Meta OAuth · Facebook Pages & Reels API'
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

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-800">
                Requested Meta Page Permissions:
              </p>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    pages_show_list
                  </code>{' '}
                  &amp;{' '}
                  <code className="font-mono text-[11px] text-slate-800">
                    pages_read_engagement
                  </code>{' '}
                  — Discover Pages you manage &amp; verify publishing status
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    pages_manage_posts
                  </code>{' '}
                  &amp;{' '}
                  <code className="font-mono text-[11px] text-slate-800">
                    publish_video
                  </code>{' '}
                  — Upload Page videos, Reels, custom thumbnails &amp; schedules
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
                {facebookPages.length > 0 ? 'Done' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => handleStartOAuth('facebook')}
                disabled={isStartingOAuth}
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

            <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="text-[11px] font-semibold text-slate-700">
                Scope Fallback Options (if Meta reports Invalid Scopes):
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={isStartingOAuth}
                  onClick={() => handleStartOAuth('facebook', 'publishing')}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-[#0A1E4D] hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                >
                  Video &amp; Reels Only (No Live Scope)
                </button>
                <button
                  type="button"
                  disabled={isStartingOAuth}
                  onClick={() => handleStartOAuth('facebook', 'discovery')}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-[#0A1E4D] hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
                >
                  Page Discovery Only (pages_show_list)
                </button>
              </div>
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
