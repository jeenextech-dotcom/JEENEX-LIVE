import {CheckCircle2, Link2} from 'lucide-react';
import type {PlatformAccount, PlatformId} from '../types/app';
import {PlatformIcon} from './BrandLogo';

interface PlatformSelectorProps {
  platforms: Record<PlatformId, PlatformAccount>;
  selected: Record<PlatformId, boolean>;
  onToggle: (platformId: PlatformId) => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  title?: string;
  subtitle?: string;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function PlatformSelector({
  platforms,
  selected,
  onToggle,
  onOpenConnectFlow,
  title = 'Target Platforms',
  subtitle = 'Choose YouTube, Facebook Page, and Instagram Professional destinations',
}: PlatformSelectorProps) {
  return (
    <div className="studio-glass rounded-2xl p-5">
      <div className="mb-3">
        <h3 className="font-display text-base font-bold text-white">{title}</h3>
        <p className="text-xs text-slate-400">{subtitle}</p>
      </div>

      <div className="divide-y divide-white/10">
        {PLATFORM_ORDER.map((id) => {
          const account = platforms[id];
          const isConnected = account.status === 'connected';
          const isExpired = Boolean(account.isExpired);
          const isEnabled = selected[id];

          return (
            <div
              key={id}
              className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <PlatformIcon platform={id} size="md" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-display text-sm font-bold text-white">
                      {account.name}
                    </p>
                    {isConnected ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                        Connected
                      </span>
                    ) : isExpired ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                        Session Expired
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                        Not Connected
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-slate-400">
                    {isConnected
                      ? account.accountHandle
                      : isExpired
                        ? 'Reconnect to publish'
                        : 'Connect account to publish'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {!isConnected && (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(account)}
                    className="btn-studio-blue inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {isExpired ? 'Reconnect' : 'Connect'}
                  </button>
                )}

                <button
                  type="button"
                  role="switch"
                  aria-checked={isEnabled}
                  aria-label={`Toggle publishing to ${account.name}`}
                  onClick={() => onToggle(id)}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors cursor-pointer ${
                    isEnabled ? 'bg-[#FF6A00]' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                      isEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
