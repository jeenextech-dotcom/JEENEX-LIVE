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
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-all-modal-title"
    >
      <div className="studio-glass max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FF6A00]/20 text-[#FF6A00] shrink-0">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <h2
                id="connect-all-modal-title"
                className="font-display text-lg font-bold text-white"
              >
                Connect Your Platforms
              </h2>
              <p className="text-xs text-slate-400">
                Link YouTube, Facebook Page, and Instagram in a few guided steps
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Connect All Platforms wizard"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Progress Bar */}
        <div className="mt-4 rounded-xl border border-white/10 bg-[#050D22]/80 p-3.5">
          <div className="flex items-center justify-between text-xs font-semibold text-white">
            <span>Connection Progress</span>
            <span className="font-mono text-cyan-300 tabular-nums">
              {connectedCount} of 3 connected
            </span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#0D6EFD] to-[#38BDF8] transition-all duration-300"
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
                    ? 'border-emerald-400/35 bg-emerald-500/10'
                    : isNext
                      ? 'border-cyan-400/45 bg-cyan-500/10'
                      : 'border-white/10 bg-[#050D22]/75'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {account.profilePictureUrl && isConnected ? (
                      <img
                        src={account.profilePictureUrl}
                        alt={account.accountHandle}
                        className="h-10 w-10 rounded-full border border-cyan-400/40 object-cover shrink-0 bg-[#040B1D]"
                      />
                    ) : (
                      <PlatformIcon platform={id} size="md" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                          Step {index + 1}
                        </span>
                        {isConnected ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Connected
                          </span>
                        ) : isExpired ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                            Session Expired
                          </span>
                        ) : isSkipped ? (
                          <span className="inline-flex items-center rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                            Skipped
                          </span>
                        ) : null}
                      </div>
                      <p className="font-display text-sm font-bold text-white">
                        {PLATFORM_CONNECT_LABELS[id]}
                      </p>
                      <p className="truncate text-xs text-slate-300">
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
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-50 cursor-pointer"
                          >
                            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
                            Skip
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={Boolean(busyPlatform)}
                          onClick={() => void handleLaunchConnect(id)}
                          className="btn-studio-blue inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold disabled:opacity-60 cursor-pointer"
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
                  <div className="mt-3 border-t border-white/10 pt-3">
                    <p className="mb-1.5 text-[11px] font-semibold text-cyan-200">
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
                              ? 'border-cyan-400 bg-cyan-500/25 text-white'
                              : 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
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
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-400/40 bg-rose-500/15 p-3 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="mt-5 flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(busyPlatform)}
            className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-60 cursor-pointer"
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
              className="btn-studio-blue inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              All Set — Continue
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
