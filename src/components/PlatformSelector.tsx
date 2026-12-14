import {AlertTriangle, CheckCircle2, Link2} from 'lucide-react';
import {getFacebookPermissionSummary} from '../services/platformConnectionSync';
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
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="mb-3">
        <h3 className="font-display text-base font-bold text-[#0A1E4D]">{title}</h3>
        <p className="text-xs text-slate-500">{subtitle}</p>
      </div>

      <div className="divide-y divide-slate-100">
        {PLATFORM_ORDER.map((id) => {
          const account = platforms[id];
          const isConnected = account.status === 'connected';
          const isEnabled = selected[id];
          const fbPerm =
            id === 'facebook' && isConnected
              ? getFacebookPermissionSummary(account)
              : null;
          const fbPublishBlocked = Boolean(fbPerm && !fbPerm.canPublishVideos);

          return (
            <div
              key={id}
              className="flex min-h-[60px] flex-wrap items-center justify-between gap-3 py-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <PlatformIcon platform={id} size="md" />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-display text-sm font-bold text-slate-900">
                      {account.name}
                    </p>
                    {isConnected ? (
                      fbPublishBlocked ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          Discovery Only · Publish Blocked
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#0D47A1]/10 px-2 py-0.5 text-[11px] font-semibold text-[#0D47A1]">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Profile Linked
                        </span>
                      )
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[#E53935]/10 px-2 py-0.5 text-[11px] font-semibold text-[#B71C1C]">
                        Connect Platform
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-slate-500">
                    {isConnected
                      ? fbPublishBlocked
                        ? `${account.accountHandle} · Missing pages_manage_posts`
                        : account.accountHandle
                      : 'OAuth not authorized yet'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {(!isConnected || fbPublishBlocked) && (
                  <button
                    type="button"
                    onClick={() => onOpenConnectFlow(account)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0D47A1] px-3 text-xs font-semibold text-white hover:bg-[#0A1E4D] cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {fbPublishBlocked ? 'Permissions' : 'Connect'}
                  </button>
                )}

                <button
                  type="button"
                  role="switch"
                  aria-checked={isEnabled}
                  aria-label={`Toggle publishing to ${account.name}`}
                  onClick={() => onToggle(id)}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors cursor-pointer ${
                    isEnabled ? 'bg-[#FF6A00]' : 'bg-slate-300'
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
