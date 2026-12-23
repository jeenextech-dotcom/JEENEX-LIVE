import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Link2,
  RefreshCw,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {SafeAvatarImg} from '../components/SafeAvatarImg';
import type {PlatformAccount, PlatformId} from '../types/app';

interface PlatformConnectionsScreenProps {
  platforms: Record<PlatformId, PlatformAccount>;
  isRefreshingConnections?: boolean;
  onRefreshConnections?: () => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onOpenConnectAll?: () => void;
  onDisconnectPlatform: (platformId: PlatformId) => void;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function isGenuineConnectionErrorNote(note?: string): boolean {
  if (!note) return false;
  if (
    note.startsWith('Connect ') ||
    note.startsWith('Subject to ') ||
    note.startsWith('Meta Graph API is configured') ||
    note.startsWith('YouTube Data API') ||
    note.startsWith('Instagram Graph API')
  ) {
    return false;
  }
  const lower = note.toLowerCase();
  return (
    note.startsWith('[') ||
    lower.includes('expired') ||
    lower.includes('revoked') ||
    lower.includes('failed') ||
    lower.includes('denied') ||
    lower.includes('not found') ||
    lower.includes('error')
  );
}

export function PlatformConnectionsScreen({
  platforms,
  isRefreshingConnections = false,
  onRefreshConnections,
  onOpenConnectFlow,
  onOpenConnectAll,
  onDisconnectPlatform,
}: PlatformConnectionsScreenProps) {
  const connectedCount = PLATFORM_ORDER.filter(
    (id) => platforms[id].status === 'connected'
  ).length;

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      {/* Glowing Header Summary Banner */}
      <section className="studio-hero-banner-blue rounded-[22px] p-5">
        <img
          src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-26 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/42 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_22px_rgba(255,106,0,0.48)] ring-1 ring-white/25">
              <Link2 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-lg font-extrabold text-white sm:text-xl">
                Connected <span className="text-[#FFB020]">Platforms</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-200/85">
                <span className="font-mono font-bold text-[#FFB020] tabular-nums">
                  {connectedCount}/3
                </span>{' '}
                destinations linked
              </p>
            </div>
          </div>

          {onRefreshConnections && (
            <button
              type="button"
              onClick={onRefreshConnections}
              disabled={isRefreshingConnections}
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-4 text-xs font-bold text-white backdrop-blur-xs transition hover:border-[#FF8533] hover:bg-white/20 disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-[#FFB020] ${isRefreshingConnections ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {isRefreshingConnections ? 'Syncing...' : 'Refresh Status'}
            </button>
          )}
        </div>
      </section>

      {/* Stacked Platform Connection Cards */}
      <section className="space-y-3" aria-label="Platform connections list">
        {PLATFORM_ORDER.map((id) => {
          const item = platforms[id];
          const isConnected = item.status === 'connected';
          const isExpired = Boolean(item.isExpired);
          const showDisconnectedError =
            !isConnected && isGenuineConnectionErrorNote(item.note);

          return (
            <div
              key={item.id}
              className={`rounded-2xl border bg-white p-4 shadow-[0_2px_10px_rgba(10,22,46,0.05)] transition-colors ${
                isConnected ? 'border-emerald-200' : 'border-[#E2E8F0]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {isConnected ? (
                    <SafeAvatarImg
                      src={item.profilePictureUrl}
                      alt={item.accountHandle}
                      className="h-11 w-11 rounded-xl object-cover border border-[#E2E8F0] shrink-0 bg-[#F8FAFC]"
                      fallback={<PlatformIcon platform={item.id} size="md" />}
                    />
                  ) : (
                    <PlatformIcon platform={item.id} size="md" />
                  )}

                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">
                      {item.name}
                    </h3>
                    <p className="truncate text-xs text-[#64748B]">
                      {isConnected
                        ? item.accountHandle
                        : isExpired
                          ? 'Session Expired'
                          : 'Not Connected'}
                    </p>
                  </div>
                </div>

                {isConnected ? (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(item)}
                    className="inline-flex h-9 items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-700 transition hover:bg-emerald-100 shrink-0 cursor-pointer"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Connected</span>
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(item)}
                    className={`h-9 rounded-xl px-4 text-xs font-bold shrink-0 cursor-pointer ${
                      isExpired
                        ? 'border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                        : 'btn-studio-navy'
                    }`}
                  >
                    {isExpired ? 'Reconnect' : 'Connect'}
                  </button>
                )}
              </div>

              {showDisconnectedError && (
                <div
                  className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                    isExpired
                      ? 'border-amber-200 bg-amber-50 text-amber-800'
                      : 'border-rose-200 bg-rose-50 text-rose-700'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.note}</span>
                </div>
              )}

              {isConnected && (
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-[#E2E8F0] pt-3">
                  {item.id === 'facebook' && (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(item)}
                      className="h-8 rounded-lg border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      Switch Page
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDisconnectPlatform(item.id)}
                    className="h-8 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                  >
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {connectedCount < 3 && onOpenConnectAll && (
        <button
          type="button"
          onClick={onOpenConnectAll}
          className="btn-studio-orange flex h-12 w-full items-center justify-center gap-2 rounded-xl px-5 text-sm font-bold cursor-pointer"
        >
          <Link2 className="h-4 w-4" aria-hidden="true" />
          <span>Connect All Platforms</span>
        </button>
      )}
    </div>
  );
}
