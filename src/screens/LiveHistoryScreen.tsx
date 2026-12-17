import {useState} from 'react';
import {
  ExternalLink,
  Eye,
  Heart,
  Info,
  MessageSquare,
  Radio,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {DeviceThumbnailImg} from '../components/DeviceThumbnailImg';
import {HistorySessionItem, PlatformId} from '../types/app';

interface LiveHistoryScreenProps {
  sessions: HistorySessionItem[];
  isRealCloudHistory?: boolean;
  onReuseInStudio: (session: HistorySessionItem) => void;
  onOpenStudio?: () => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function LiveHistoryScreen({
  sessions,
  isRealCloudHistory = false,
  onReuseInStudio,
  onOpenStudio,
}: LiveHistoryScreenProps) {
  const [selectedSession, setSelectedSession] = useState<HistorySessionItem | null>(
    null
  );

  return (
    <div className="space-y-5">
      {!isRealCloudHistory ? (
        <div className="studio-glass flex items-start gap-3 rounded-2xl border-cyan-400/25 p-4 text-xs text-slate-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
          <div>
            <p className="font-bold text-white">Preview Broadcast History</p>
            <p className="mt-0.5 text-slate-400">
              Sign in with Google or Email to record real multi-platform live sessions to your account.
            </p>
          </div>
        </div>
      ) : (
        <div className="studio-glass flex items-start gap-3 rounded-2xl border-cyan-400/25 p-4 text-xs text-slate-200">
          <Radio className="mt-0.5 h-4 w-4 shrink-0 text-[#FF6A00]" aria-hidden="true" />
          <div>
            <p className="font-bold text-white">Live Broadcast Logs</p>
            <p className="mt-0.5 text-slate-400">
              Saved sessions from your real JEENEX LIVE broadcasts.
            </p>
          </div>
        </div>
      )}

      {sessions.length === 0 ? (
        <div className="studio-glass rounded-2xl p-8 text-center">
          <Radio className="mx-auto mb-3 h-9 w-9 text-[#FF6A00]" aria-hidden="true" />
          <p className="font-display text-base font-bold text-white">
            No Live Broadcasts Recorded Yet
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Start a real live stream from Live Studio to record session logs and platform broadcast links here.
          </p>
          {onOpenStudio && (
            <button
              type="button"
              onClick={onOpenStudio}
              className="btn-studio-orange mt-4 inline-flex h-10 items-center gap-2 rounded-xl px-4 text-xs font-bold cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              Open Live Studio
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {sessions.map((session) => {
            const isSampleSession = session.isSample !== false && !isRealCloudHistory;
            return (
              <article
                key={session.id}
                className="studio-glass flex flex-col justify-between overflow-hidden rounded-2xl"
              >
                <div>
                  <div className="relative aspect-video w-full bg-[#040B1D]">
                    {session.thumbnailDeviceMediaId || session.thumbnailUrl ? (
                      <DeviceThumbnailImg
                        mediaId={session.thumbnailDeviceMediaId}
                        fallbackUrl={session.thumbnailUrl}
                        alt={session.title}
                        className="h-full w-full object-cover"
                        fallbackIconClassName="h-8 w-8 text-[#FF6A00]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-[#060F28] text-white">
                        <Radio className="mb-1.5 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                          Live Broadcast Log
                        </span>
                      </div>
                    )}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                    {session.aspectRatio && (
                      <span className="absolute top-2.5 left-3 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[11px] font-semibold text-cyan-200">
                        {session.aspectRatio}
                      </span>
                    )}
                    <span className="absolute bottom-2.5 right-3 rounded-md bg-black/80 px-2 py-1 font-mono text-xs font-semibold text-white tabular-nums">
                      {session.duration}
                    </span>
                  </div>

                  <div className="p-4">
                    <h3 className="font-display text-base font-bold text-white">
                      {session.title}
                    </h3>
                    <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                      {session.date} · {session.startTime}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      {session.platforms.map((p) => (
                        <PlatformIcon key={p} platform={p} size="sm" />
                      ))}
                    </div>

                    <div className="mt-4 border-t border-white/10 pt-3">
                      <p className="mb-1.5 text-[11px] font-semibold text-slate-400">
                        {isSampleSession ? 'Preview Metrics' : 'Recorded Broadcast Metrics'}
                      </p>
                      <div className="flex items-center gap-4 text-xs font-semibold text-slate-200 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                          {session.sampleStats.views.toLocaleString()}
                        </span>
                        {isSampleSession && (
                          <>
                            <span className="inline-flex items-center gap-1">
                              <Heart className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                              {session.sampleStats.likes.toLocaleString()}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                              {session.sampleStats.comments.toLocaleString()}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="border-t border-white/10 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setSelectedSession(session)}
                    className="h-10 w-full rounded-xl border border-white/15 bg-white/5 text-xs font-bold text-white hover:bg-white/10 cursor-pointer"
                  >
                    View Details
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Session Details Modal */}
      {selectedSession && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-md sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-detail-title"
        >
          <div className="studio-glass w-full max-w-lg rounded-t-3xl p-6 text-slate-100 shadow-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-[#FF6A00]">
                  Broadcast Session Summary
                </p>
                <h2
                  id="history-detail-title"
                  className="mt-0.5 font-display text-xl font-bold text-white"
                >
                  {selectedSession.title}
                </h2>
                <p className="mt-0.5 text-xs text-slate-400 font-mono tabular-nums">
                  {selectedSession.date} · {selectedSession.startTime} · Duration{' '}
                  {selectedSession.duration}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                aria-label="Close session details"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedSession.description && (
              <p className="mt-4 text-sm text-slate-300">{selectedSession.description}</p>
            )}

            <div className="mt-5 space-y-2.5">
              <p className="text-xs font-bold text-white">
                Per-Platform Broadcast Summary
              </p>
              {PLATFORM_IDS.map((pid) => {
                const breakdown = selectedSession.platformBreakdown[pid];
                return (
                  <div
                    key={pid}
                    className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050D22]/80 px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PlatformIcon platform={pid} size="sm" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold capitalize text-white">
                          {pid}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {breakdown.statusLabel}
                        </p>
                      </div>
                    </div>
                    {breakdown.watchUrl ? (
                      <a
                        href={breakdown.watchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline shrink-0"
                      >
                        Watch
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="font-mono text-xs font-semibold text-slate-300 tabular-nums shrink-0">
                        {breakdown.enabled
                          ? `${breakdown.sampleViews.toLocaleString()} viewers`
                          : '—'}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                className="h-11 flex-1 rounded-xl border border-white/15 bg-white/5 text-sm font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const s = selectedSession;
                  setSelectedSession(null);
                  onReuseInStudio(s);
                }}
                className="btn-studio-orange inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-bold cursor-pointer"
              >
                <Radio className="h-4 w-4" aria-hidden="true" />
                Reuse in Studio
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
