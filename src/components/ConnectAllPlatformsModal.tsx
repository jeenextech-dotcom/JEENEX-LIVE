import {useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Loader2,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import {
  CONNECT_ALL_PLATFORM_ORDER,
  getNextPlatformToConnect,
  persistConnectAllSession,
} from '../services/connectAllFlow';
import type {FacebookPublicPageItem} from '../services/publishingApiService';
import type {PlatformAccount, PlatformId} from '../types/app';
import {PlatformIcon} from './BrandLogo';
import {SafeAvatarImg} from './SafeAvatarImg';

interface ConnectAllPlatformsModalProps {
  open: boolean;
  userId: string;
  platforms: Record<PlatformId, PlatformAccount>;
  facebookPages: FacebookPublicPageItem[];
  skippedPlatforms: PlatformId[];
  onSkipPlatform: (platformId: PlatformId) => void;
  onStartOAuth: (platformId: PlatformId) => Promise<string | null>;
  onSelectFacebookPage: (pageId: string) => Promise<void>;
  onClose: () => void;
}

const PLATFORM_DESCRIPTIONS: Record<PlatformId, string> = {
  youtube: 'Publish Videos & Shorts, custom thumbnails, and live streams',
  facebook: 'Publish Page Videos, Reels, and Facebook Live broadcasts',
  instagram: 'Automatically publish Instagram Reels from your device videos',
};

const PLATFORM_CONNECT_LABELS: Record<PlatformId, string> = {
  youtube: 'YouTube Channel',
  facebook: 'Facebook Page',
  instagram: 'Instagram Account',
};

export function ConnectAllPlatformsModal({
  open,
  userId,
  platforms,
  facebookPages,
  skippedPlatforms,
  onSkipPlatform,
  onStartOAuth,
  onSelectFacebookPage,
  onClose,
}: ConnectAllPlatformsModalProps) {
  const [busyPlatform, setBusyPlatform] = useState<PlatformId | null>(null);
  const [switchingPageId, setSwitchingPageId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!open) return null;

  const connectedCount = CONNECT_ALL_PLATFORM_ORDER.filter(
    (id) => platforms[id].status === 'connected'
  ).length;
  const nextPlatform = getNextPlatformToConnect(platforms, skippedPlatforms);
  const progressPercent = Math.round(
    (connectedCount / CONNECT_ALL_PLATFORM_ORDER.length) * 100
  );

  const handleLaunchConnect = async (platformId: PlatformId) => {
    if (busyPlatform) return;
    setErrorMessage(null);
    setBusyPlatform(platformId);
    persistConnectAllSession({
      active: true,
      skipped: skippedPlatforms.filter((id) => id !== platformId),
      userId,
    });
    try {
      const err = await onStartOAuth(platformId);
      if (err) {
        setErrorMessage(err);
        setBusyPlatform(null);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : `Unable to start ${PLATFORM_CONNECT_LABELS[platformId]} connection.`
      );
      setBusyPlatform(null);
    }
  };

  const handlePageSelect = async (pageId: string) => {
    if (switchingPageId) return;
    setErrorMessage(null);
    setSwitchingPageId(pageId);
    try {
      await onSelectFacebookPage(pageId);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Unable to switch Facebook Page.'
      );
    } finally {
      setSwitchingPageId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#020617]/78 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-all-modal-title"
    >
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/80 bg-white text-[#0F172A] shadow-[0_24px_64px_rgba(0,0,0,0.68)] sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 bg-gradient-to-r from-[#0A162E] via-[#132247] to-[#2B1248] px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shrink-0 shadow-[0_0_16px_rgba(255,106,0,0.45)]">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2
                id="connect-all-modal-title"
                className="font-display text-lg font-extrabold text-white"
              >
                Connect Your Platforms
              </h2>
              <p className="text-xs text-slate-300">
                Link YouTube, Facebook Page, and Instagram in a few guided steps
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connect All Platforms wizard"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:bg-white/20 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6">

        {/* Progress Bar */}
        <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#0A162E]">
            <span>Connection Progress</span>
            <span className="font-mono text-[#FF6A00] tabular-nums">
              {connectedCount} of 3 connected
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-[#FF6A00] transition-all duration-300"
              style={{width: `${progressPercent}%`}}
            />
          </div>
        </div>

        {/* Steps */}
        <div className="mt-4 space-y-3">
          {CONNECT_ALL_PLATFORM_ORDER.map((id, index) => {
            const account = platforms[id];
            const isConnected = account.status === 'connected';
            const isExpired = Boolean(account.isExpired);
            const isSkipped = !isConnected && skippedPlatforms.includes(id);
            const isNext = nextPlatform === id;
            const isBusy = busyPlatform === id;

            return (
              <div
                key={id}
                className={`rounded-2xl border p-4 transition-colors ${
                  isConnected
                    ? 'border-emerald-200 bg-emerald-50/70'
                    : isNext
                      ? 'border-[#FF6A00] bg-orange-50/60'
                      : 'border-[#E2E8F0] bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {isConnected ? (
                      <SafeAvatarImg
                        src={account.profilePictureUrl}
                        alt={account.accountHandle}
                        className="h-10 w-10 rounded-full border border-[#E2E8F0] object-cover shrink-0 bg-slate-100"
                        fallback={<PlatformIcon platform={id} size="md" />}
                      />
                    ) : (
                      <PlatformIcon platform={id} size="md" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                          Step {index + 1}
                        </span>
                        {isConnected ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Connected
                          </span>
                        ) : isExpired ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            Session Expired
                          </span>
                        ) : isSkipped ? (
                          <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-[#475569]">
                            Skipped
                          </span>
                        ) : null}
                      </div>
                      <p className="font-display text-sm font-bold text-[#0A162E]">
                        {PLATFORM_CONNECT_LABELS[id]}
                      </p>
                      <p className="truncate text-xs text-[#475569]">
                        {isConnected ? account.accountHandle : PLATFORM_DESCRIPTIONS[id]}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!isConnected && (
                      <>
                        {!isSkipped && (
                          <button
                            type="button"
                            disabled={Boolean(busyPlatform)}
                            onClick={() => onSkipPlatform(id)}
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-[#CBD5E1] bg-white px-2.5 text-xs font-semibold text-[#475569] hover:bg-slate-50 hover:text-[#0A162E] disabled:opacity-50 cursor-pointer"
                          >
                            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                            Skip
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(busyPlatform)}
                          onClick={() => void handleLaunchConnect(id)}
                          className="btn-studio-navy inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold disabled:opacity-60 cursor-pointer"
                        >
                          {isBusy ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Connecting...
                            </>
                          ) : isExpired ? (
                            <>
                              Reconnect
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </>
                          ) : (
                            <>
                              Connect
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </>
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Inline Facebook Page selector */}
                {id === 'facebook' && isConnected && facebookPages.length > 1 && (
                  <div className="mt-3 border-t border-[#E2E8F0] pt-3">
                    <p className="mb-1.5 text-[11px] font-semibold text-[#0A162E]">
                      Active Facebook Page ({facebookPages.length} available)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {facebookPages.map((page) => (
                        <button
                          key={page.pageId}
                          type="button"
                          disabled={page.isSelected || Boolean(switchingPageId)}
                          onClick={() => void handlePageSelect(page.pageId)}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                            page.isSelected
                              ? 'border-[#0A162E] bg-[#0A162E] text-white'
                              : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-slate-50'
                          }`}
                        >
                          {switchingPageId === page.pageId
                            ? 'Switching...'
                            : page.pageName}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(busyPlatform)}
            className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-4 text-sm font-semibold text-[#0A162E] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
          >
            {nextPlatform ? 'Finish Later' : 'Close'}
          </button>

          {nextPlatform ? (
            <button
              type="button"
              disabled={Boolean(busyPlatform)}
              onClick={() => void handleLaunchConnect(nextPlatform)}
              className="btn-studio-orange inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60 cursor-pointer"
            >
              {busyPlatform === nextPlatform ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Redirecting...
                </>
              ) : (
                <>
                  Connect {PLATFORM_CONNECT_LABELS[nextPlatform]}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="btn-studio-navy inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              All Set — Continue
            </button>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}
