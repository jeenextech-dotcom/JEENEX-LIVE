import {useState} from 'react';
import {Eye, Heart, Info, MessageSquare, Radio, X} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {HistorySessionItem, PlatformId} from '../types/app';

interface LiveHistoryScreenProps {
  sessions: HistorySessionItem[];
  onReuseInStudio: (session: HistorySessionItem) => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function LiveHistoryScreen({
  sessions,
  onReuseInStudio,
}: LiveHistoryScreenProps) {
  const [selectedSession, setSelectedSession] = useState<HistorySessionItem | null>(
    null
  );

  return (
    <div className="space-y-5">
      {/* Sample Data Notice */}
      <div className="flex items-start gap-3 rounded-2xl border border-[#0D47A1]/20 bg-[#0D47A1]/5 p-4 text-xs text-[#0A1E4D]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0D47A1]" aria-hidden="true" />
        <div>
          <p className="font-bold">Sample Prototype History</p>
          <p className="mt-0.5 text-slate-600">
            Session durations and view/like/comment figures below are clearly labelled sample prototype statistics for UI demonstration.
          </p>
        </div>
      </div>

      {/* History List */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {sessions.map((session) => (
          <article
            key={session.id}
            className="flex flex-col justify-between overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs"
          >
            <div>
              <div className="relative aspect-video w-full bg-slate-900">
                <img
                  src={session.thumbnailUrl}
                  alt={session.title}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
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
                    Sample Statistics
                  </p>
                  <div className="flex items-center gap-4 text-xs font-semibold text-slate-700 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      {session.sampleStats.views.toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Heart className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                      {session.sampleStats.likes.toLocaleString()}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="h-3.5 w-3.5 text-[#0D47A1]" aria-hidden="true" />
                      {session.sampleStats.comments.toLocaleString()}
                    </span>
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
        ))}
      </div>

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
                  Sample Session Summary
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

            <p className="mt-4 text-sm text-slate-600">{selectedSession.description}</p>

            <div className="mt-5 space-y-2.5">
              <p className="text-xs font-bold text-[#0A1E4D]">
                Per-Platform Sample Breakdown
              </p>
              {PLATFORM_IDS.map((pid) => {
                const breakdown = selectedSession.platformBreakdown[pid];
                return (
                  <div
                    key={pid}
                    className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-3">
                      <PlatformIcon platform={pid} size="sm" />
                      <div>
                        <p className="text-xs font-bold capitalize text-slate-900">
                          {pid}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {breakdown.statusLabel}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-xs font-semibold text-[#0A1E4D] tabular-nums">
                      {breakdown.enabled
                        ? `${breakdown.sampleViews.toLocaleString()} sample views`
                        : '—'}
                    </span>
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
