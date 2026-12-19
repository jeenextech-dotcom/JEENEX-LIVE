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
      <section className="studio-hero-banner-blue rounded-[22px] p-5">
        <img
          src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-26 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/40 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_22px_rgba(255,106,0,0.48)]">
              {isRealCloudHistory ? (
                <Radio className="h-6 w-6" aria-hidden="true" />
              ) : (
                <Info className="h-6 w-6" aria-hidden="true" />
              )}
            </span>
            <div>
              <h2 className="font-display text-xl font-extrabold text-white">
                {isRealCloudHistory ? (
                  <>
                    Live Broadcast <span className="text-[#FFB020]">Logs</span>
                  </>
                ) : (
                  <>
                    Preview Broadcast <span className="text-[#FFB020]">History</span>
                  </>
                )}
              </h2>
              <p className="text-xs text-slate-200/85">
                {isRealCloudHistory
                  ? 'Saved sessions from your JEENEX LIVE broadcasts'
                  : 'Sign in with Google or Email to record real live sessions'}
              </p>
            </div>
          </div>

          {onOpenStudio && (
            <button
              type="button"
              onClick={onOpenStudio}
              className="btn-studio-orange inline-flex h-10 items-center gap-2 rounded-full px-5 text-xs font-extrabold cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              Open Live Studio
            </button>
          )}
        </div>
      </section>

      {sessions.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white p-8 text-center">
          <Radio className="mx-auto mb-3 h-9 w-9 text-[#FF6A00]" aria-hidden="true" />
          <p className="font-display text-base font-bold text-[#0A162E]">
            No Live Broadcasts Recorded Yet
          </p>
          <p className="mt-1 text-xs text-[#64748B]">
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
                  <div className="relative aspect-video w-full bg-[#0A162E]">
                    {session.thumbnailDeviceMediaId || session.thumbnailUrl ? (
                      <DeviceThumbnailImg
                        mediaId={session.thumbnailDeviceMediaId}
                        fallbackUrl={session.thumbnailUrl}
                        alt={session.title}
                        className="h-full w-full object-cover"
                        fallbackIconClassName="h-8 w-8 text-[#FF6A00]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-[#0A162E] text-white">
                        <Radio className="mb-1.5 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                          Live Broadcast Log
                        </span>
                      </div>
                    )}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                    {session.aspectRatio && (
                      <span className="absolute top-2.5 left-3 rounded-md bg-black/75 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                        {session.aspectRatio}
                      </span>
                    )}
                    <span className="absolute bottom-2.5 right-3 rounded-md bg-black/80 px-2 py-1 font-mono text-xs font-bold text-white tabular-nums">
                      {session.duration}
                    </span>
                  </div>

                  <div className="p-4">
                    <h3 className="font-display text-base font-bold text-[#0A162E]">
                      {session.title}
                    </h3>
                    <p className="mt-1 text-xs text-[#64748B] font-mono tabular-nums">
                      {session.date} · {session.startTime}
                    </p>

                    <div className="mt-3 flex items-center gap-2">
                      {session.platforms.map((p) => (
                        <PlatformIcon key={p} platform={p} size="sm" />
                      ))}
                    </div>

                    <div className="mt-4 border-t border-[#E2E8F0] pt-3">
                      <p className="mb-1.5 text-[11px] font-semibold text-[#64748B]">
                        {isSampleSession ? 'Preview Metrics' : 'Recorded Broadcast Metrics'}
                      </p>
                      <div className="flex items-center gap-4 text-xs font-bold text-[#0A162E] tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <Eye className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                          {session.sampleStats.views.toLocaleString()}
                        </span>
                        {isSampleSession && (
                          <>
                            <span className="inline-flex items-center gap-1">
                              <Heart className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                              {session.sampleStats.likes.toLocaleString()}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <MessageSquare className="h-3.5 w-3.5 text-[#0A162E]" aria-hidden="true" />
                              {session.sampleStats.comments.toLocaleString()}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="border-t border-[#E2E8F0] px-4 py-3">
                  <button
                    type="button"
                    onClick={() => setSelectedSession(session)}
                    className="h-10 w-full rounded-xl border border-[#CBD5E1] bg-white text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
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
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#020617]/78 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="history-detail-title"
        >
          <div className="w-full max-w-lg rounded-t-3xl bg-white p-6 text-[#0F172A] shadow-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold text-[#FF6A00]">
                  Broadcast Session Summary
                </p>
                <h2
                  id="history-detail-title"
                  className="mt-0.5 font-display text-xl font-extrabold text-[#0A162E]"
                >
                  {selectedSession.title}
                </h2>
                <p className="mt-0.5 text-xs text-[#64748B] font-mono tabular-nums">
                  {selectedSession.date} · {selectedSession.startTime} · Duration{' '}
                  {selectedSession.duration}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                aria-label="Close session details"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0A162E] cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedSession.description && (
              <p className="mt-4 text-sm text-[#334155]">{selectedSession.description}</p>
            )}

            <div className="mt-5 space-y-2.5">
              <p className="text-xs font-bold text-[#0A162E]">
                Per-Platform Broadcast Summary
              </p>
              {PLATFORM_IDS.map((pid) => {
                const breakdown = selectedSession.platformBreakdown[pid];
                return (
                  <div
                    key={pid}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <PlatformIcon platform={pid} size="sm" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold capitalize text-[#0A162E]">
                          {pid}
                        </p>
                        <p className="text-[11px] text-[#64748B] truncate">
                          {breakdown.statusLabel}
                        </p>
                      </div>
                    </div>
                    {breakdown.watchUrl ? (
                      <a
                        href={breakdown.watchUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-bold text-[#FF6A00] hover:underline shrink-0"
                      >
                        Watch
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="font-mono text-xs font-semibold text-[#334155] tabular-nums shrink-0">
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
                className="h-11 flex-1 rounded-xl border border-[#CBD5E1] bg-white text-sm font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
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
