import {
  CalendarClock,
  CheckCircle2,
  History,
  Radio,
  Settings,
  Video,
  XCircle,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {AppScreen, PlatformAccount, PlatformId, UserProfile} from '../types/app';

interface HomeDashboardScreenProps {
  user: UserProfile;
  platforms: Record<PlatformId, PlatformAccount>;
  upcomingCount: number;
  historyCount: number;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onDisconnectPlatform: (platformId: PlatformId) => void;
  onNavigate: (screen: AppScreen) => void;
}

const PLATFORM_ORDER: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function HomeDashboardScreen({
  user,
  platforms,
  upcomingCount,
  historyCount,
  onOpenConnectFlow,
  onDisconnectPlatform,
  onNavigate,
}: HomeDashboardScreenProps) {
  const connectedCount = PLATFORM_ORDER.filter(
    (id) => platforms[id].status === 'connected'
  ).length;

  return (
    <div className="space-y-6">
      {/* User Profile & Greeting Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#0A1E4D] font-display text-xl font-bold text-white">
              {user.name.charAt(0).toUpperCase() || 'J'}
            </div>
            <div>
              <h2 className="font-display text-xl font-bold text-[#0A1E4D] sm:text-2xl">
                Hello, {user.name}
              </h2>
              {user.email && (
                <p className="text-xs font-medium text-slate-500">{user.email}</p>
              )}
              <p className="mt-0.5 text-sm text-slate-600">
                Ready to Go Live? ·{' '}
                <span className="font-medium text-[#0D47A1] tabular-nums">
                  {connectedCount} of 3 platforms connected
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="inline-flex h-11 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-4 text-xs font-semibold text-[#0A1E4D] hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Edit Profile
          </button>
        </div>
      </section>

      {/* Platform Connection Cards (YouTube, Facebook, Instagram ONLY) */}
      <section aria-labelledby="platforms-heading">
        <div className="mb-3 flex items-center justify-between">
          <h3
            id="platforms-heading"
            className="font-display text-base font-bold text-[#0A1E4D]"
          >
            Broadcast Platforms
          </h3>
          <span className="text-xs font-medium text-slate-500">
            Prototype connection controls
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {PLATFORM_ORDER.map((id) => {
            const item = platforms[id];
            const isConnected = item.status === 'connected';
            return (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <PlatformIcon platform={item.id} size="md" />
                      <div>
                        <h4 className="font-display text-base font-bold text-slate-900">
                          {item.name}
                        </h4>
                        <p className="text-xs text-slate-500 truncate max-w-[160px]">
                          {isConnected ? item.accountHandle : 'Not linked'}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex items-center gap-2 text-xs font-semibold">
                    {isConnected ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                        <span className="text-emerald-700">Connected</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 text-[#E53935] shrink-0" aria-hidden="true" />
                        <span className="text-[#E53935]">Disconnected</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100">
                  {isConnected ? (
                    <button
                      type="button"
                      onClick={() => onDisconnectPlatform(item.id)}
                      className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-4 text-xs font-semibold text-slate-700 transition-colors hover:border-[#E53935]/40 hover:bg-[#E53935]/5 hover:text-[#E53935] cursor-pointer"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(item)}
                      className="h-11 w-full rounded-xl bg-[#0D47A1] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#0A1E4D] cursor-pointer"
                    >
                      + Connect {item.name}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Primary Large Orange GO LIVE CTA */}
      <section>
        <button
          type="button"
          onClick={() => onNavigate('studio')}
          className="flex min-h-[68px] w-full items-center justify-center gap-3 rounded-2xl bg-[#FF6A00] px-6 py-4 text-white shadow-md transition-colors hover:bg-[#E65F00] cursor-pointer"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/20 shrink-0">
            <Radio className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="text-left">
            <span className="block font-display text-lg font-bold tracking-tight">
              GO LIVE
            </span>
            <span className="block text-xs font-medium text-white/90">
              Multi-Streaming Studio · YouTube, Facebook &amp; Instagram
            </span>
          </span>
        </button>
      </section>

      {/* Dashboard Shortcuts Grid */}
      <section aria-labelledby="shortcuts-heading">
        <h3
          id="shortcuts-heading"
          className="mb-3 font-display text-base font-bold text-[#0A1E4D]"
        >
          Workspace Shortcuts
        </h3>

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="flex min-h-[112px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-xs transition-colors hover:border-[#FF6A00] cursor-pointer"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FF6A00]/10 text-[#FF6A00]">
              <Video className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-[#0A1E4D]">Live Studio</p>
              <p className="mt-0.5 text-xs text-slate-500">Camera &amp; stream setup</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('schedule')}
            className="flex min-h-[112px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-xs transition-colors hover:border-[#0D47A1] cursor-pointer"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0D47A1]/10 text-[#0D47A1]">
              <CalendarClock className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-[#0A1E4D]">Live Schedule</p>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {upcomingCount} upcoming planned
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="flex min-h-[112px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-xs transition-colors hover:border-[#0D47A1] cursor-pointer"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0A1E4D]/10 text-[#0A1E4D]">
              <History className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-[#0A1E4D]">Live History</p>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {historyCount} sample sessions
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="flex min-h-[112px] flex-col items-start justify-between rounded-2xl border border-slate-200 bg-white p-5 text-left shadow-xs transition-colors hover:border-[#0D47A1] cursor-pointer"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
              <Settings className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-[#0A1E4D]">Settings</p>
              <p className="mt-0.5 text-xs text-slate-500">Quality, profile &amp; audio</p>
            </div>
          </button>
        </div>
      </section>
    </div>
  );
}
