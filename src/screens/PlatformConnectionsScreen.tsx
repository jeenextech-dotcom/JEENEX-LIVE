import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Link2,
  RefreshCw,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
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
      {/* Header Summary Bar */}
      <section className="studio-glass flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 sm:p-5">
        <div>
          <h2 className="font-display text-lg font-bold text-white">
            Connected Channels &amp; Pages
          </h2>
          <p className="mt-0.5 text-xs text-slate-300">
            <span className="font-mono font-bold text-cyan-300 tabular-nums">
              {connectedCount}/3
            </span>{' '}
            destinations connected to your creator studio
          </p>
        </div>

        {onRefreshConnections && (
          <button
            type="button"
            onClick={onRefreshConnections}
            disabled={isRefreshingConnections}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-cyan-400/25 bg-white/5 px-3.5 text-xs font-semibold text-cyan-200 transition hover:bg-white/10 hover:text-white disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshingConnections ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {isRefreshingConnections ? 'Syncing...' : 'Refresh Status'}
          </button>
        )}
      </section>

      {/* Stacked Platform Connection Cards (Exact Reference 1 Mobile Layout + Clean Desktop Rows) */}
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
              className={`studio-glass rounded-2xl p-4 transition-colors ${
                isConnected ? 'border-emerald-400/30' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {item.profilePictureUrl && isConnected ? (
                    <img
                      src={item.profilePictureUrl}
                      alt={item.accountHandle}
                      className="h-11 w-11 rounded-xl object-cover border border-cyan-400/40 shrink-0 bg-[#040B1D]"
                    />
                  ) : (
                    <PlatformIcon platform={item.id} size="md" />
                  )}

                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-bold text-white sm:text-base">
                      {item.name}
                    </h3>
                    <p className="truncate text-xs text-slate-300">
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
                    className="inline-flex h-9 items-center gap-1 rounded-xl border border-emerald-400/35 bg-emerald-500/20 px-3 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/30 shrink-0 cursor-pointer"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Connected</span>
                    <ChevronRight className="h-3.5 w-3.5 text-emerald-200/80" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(item)}
                    className={`h-9 rounded-xl px-4 text-xs font-bold shrink-0 cursor-pointer ${
                      isExpired
                        ? 'border border-amber-400/40 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30'
                        : 'border border-white/15 bg-white/10 text-white hover:bg-white/20'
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
                      ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                      : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.note}</span>
                </div>
              )}

              {isConnected && (
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-3">
                  {item.id === 'facebook' && (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(item)}
                      className="h-8 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 cursor-pointer"
                    >
                      Switch Page
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDisconnectPlatform(item.id)}
                    className="h-8 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                  >
                    Disconnect
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {/* Primary Electric Blue Connect All CTA (Matches Reference 1) */}
      {connectedCount < 3 && onOpenConnectAll && (
        <button
          type="button"
          onClick={onOpenConnectAll}
          className="btn-studio-blue flex h-12 w-full items-center justify-center gap-2 rounded-xl px-5 text-sm font-bold cursor-pointer"
        >
          <Link2 className="h-4 w-4" aria-hidden="true" />
          <span>Connect All Platforms</span>
        </button>
      )}
    </div>
  );
}
