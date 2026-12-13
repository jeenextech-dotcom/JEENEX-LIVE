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
      {/* Header Notice */}
      {!isRealCloudHistory ? (
        <div className="flex items-start gap-3 rounded-2xl border border-[#0D47A1]/20 bg-[#0D47A1]/5 p-4 text-xs text-[#0A1E4D]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0D47A1]" aria-hidden="true" />
          <div>
            <p className="font-bold">Sample Prototype History</p>
            <p className="mt-0.5 text-slate-600">
              Session durations and view/like/comment figures below are clearly labelled sample prototype statistics for UI demonstration.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-2xl border border-[#0D47A1]/20 bg-[#0D47A1]/5 p-4 text-xs text-[#0A1E4D]">
          <Radio className="mt-0.5 h-4 w-4 shrink-0 text-[#0D47A1]" aria-hidden="true" />
          <div>
            <p className="font-bold">Live Broadcast History</p>
            <p className="mt-0.5 text-slate-600">
              Saved sessions from your real JEENEX LIVE broadcasts. No video binaries are stored on JEENEX LIVE servers.
            </p>
          </div>
        </div>
      )}

      {sessions.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xs">
          <Radio className="mx-auto mb-3 h-9 w-9 text-[#0D47A1]" aria-hidden="true" />
          <p className="font-display text-base font-bold text-[#0A1E4D]">
            No Live Broadcasts Recorded Yet
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Start a real live stream from Live Studio to record session logs and platform broadcast links here.
          </p>
          {onOpenStudio && (
            <button
              type="button"
              onClick={onOpenStudio}
              className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white hover:bg-[#E65F00] cursor-pointer"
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
                className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
              >
                <div>
                  <div className="relative aspect-video w-full bg-[#0A1E4D]">
                    {session.thumbnailUrl ? (
                      <img
                        src={session.thumbnailUrl}
                        alt={session.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-[#0A1E4D] text-white">
                        <Radio className="mb-1.5 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                          Live Broadcast Log
                        </span>
                      </div>
                    )}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                    <span className="absolute bottom-2.5 right-3 rounded-md bg-black/80 px-2 py-1 font-mono text-xs font-semibold text-white tabular-nums">
                      {session.duration}
                    </span>
                  </div>

                  <div className="p-4">
                    <h3 className="font-display text-base font-bold text-[#0A1E4D]">
                      {session.title}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                      {session.date} · {session.startTime}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      {session.platforms.map((p) => (
                        <PlatformIcon key={p} platform={p} size="sm" />
                      ))}
                    </div>

                    <div className="mt-4 border-t border-slate-100 pt-3">
                      <p className="mb-1.5 text-[11px] font-semibold text-slate-400">
                        {isSampleSession ? 'Sample Statistics' : 'Recorded Broadcast Metrics'}
                      </p>
                      <div className="flex items-center gap-4 text-xs font-semibold text-slate-700 tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                          {session.sampleStats.views.toLocaleString()}
                        </span>
                        {isSampleSession && (
                          <>
                            <span className="inline-flex items-center gap-1">
                              <Heart className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                              {session.sampleStats.likes.toLocaleString()}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="h-3.5 w-3.5 text-[#0D47A1]" aria-hidden="true" />
                              {session.sampleStats.comments.toLocaleString()}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="border-t border-slate-100 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setSelectedSession(session)}
                    className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-[#0A1E4D] hover:bg-slate-100 cursor-pointer"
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
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/65 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-detail-title"
        >
          <div className="w-full max-w-lg rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold text-[#FF6A00]">
                  {selectedSession.isSample !== false && !isRealCloudHistory
                    ? 'Sample Session Summary'
                    : 'Broadcast Session Summary'}
                </p>
                <h2
                  id="history-detail-title"
                  className="mt-0.5 font-display text-xl font-bold text-[#0A1E4D]"
                >
                  {selectedSession.title}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  {selectedSession.date} · {selectedSession.startTime} · Duration{' '}
                  {selectedSession.duration}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                aria-label="Close session details"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedSession.description && (
              <p className="mt-4 text-sm text-slate-600">{selectedSession.description}</p>
            )}

            <div className="mt-5 space-y-2.5">
              <p className="text-xs font-bold text-[#0A1E4D]">
                {selectedSession.isSample !== false && !isRealCloudHistory
                  ? 'Per-Platform Sample Breakdown'
                  : 'Per-Platform Broadcast Summary'}
              </p>
              {PLATFORM_IDS.map((pid) => {
                const breakdown = selectedSession.platformBreakdown[pid];
                return (
                  <div
                    key={pid}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PlatformIcon platform={pid} size="sm" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold capitalize text-slate-900">
                          {pid}
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {breakdown.statusLabel}
                        </p>
                      </div>
                    </div>
                    {breakdown.watchUrl ? (
                      <a
                        href={breakdown.watchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0D47A1] hover:underline shrink-0"
                      >
                        Watch
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="font-mono text-xs font-semibold text-[#0A1E4D] tabular-nums shrink-0">
                        {breakdown.enabled
                          ? selectedSession.isSample !== false && !isRealCloudHistory
                            ? `${breakdown.sampleViews.toLocaleString()} sample views`
                            : `${breakdown.sampleViews.toLocaleString()} viewers`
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
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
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
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] text-sm font-bold text-white hover:bg-[#E65F00] cursor-pointer"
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
