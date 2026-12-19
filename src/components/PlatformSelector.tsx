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
  subtitle = 'Select destinations for this upload',
}: PlatformSelectorProps) {
  return (
    <div className="studio-glass rounded-2xl p-3.5 sm:p-4">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">{title}</h3>
        <p className="text-[11px] text-[#64748B]">{subtitle}</p>
      </div>

      <div className="space-y-2">
        {PLATFORM_ORDER.map((id) => {
          const account = platforms[id];
          const isConnected = account.status === 'connected';
          const isExpired = Boolean(account.isExpired);
          const isEnabled = selected[id];

          return (
            <div
              key={id}
              className="flex items-center justify-between gap-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <PlatformIcon platform={id} size="sm" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <p className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
                      {account.name}
                    </p>
                    {isConnected ? (
                      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
                        Connected
                      </span>
                    ) : isExpired ? (
                      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                        Expired
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 text-[#475569] border border-[#E2E8F0]">
                        Not Connected
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[11px] text-[#64748B]">
                    {isConnected
                      ? account.accountHandle
                      : isExpired
                        ? 'Reconnect to publish'
                        : 'Connect account'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {!isConnected && (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(account)}
                    className="btn-studio-navy inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11px] font-semibold cursor-pointer"
                  >
                    <Link2 className="h-3 w-3" aria-hidden="true" />
                    {isExpired ? 'Reconnect' : 'Connect'}
                  </button>
                )}

                <button
                  type="button"
                  role="switch"
                  aria-checked={isEnabled}
                  aria-label={`Toggle publishing to ${account.name}`}
                  onClick={() => onToggle(id)}
                  className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer ${
                    isEnabled ? 'bg-[#FF6A00]' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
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
