import {ReactNode, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Bell,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Film,
  History,
  Home,
  Link2,
  Menu,
  Radio,
  Settings,
  UploadCloud,
  User,
  Video,
  X,
} from 'lucide-react';
import {AppScreen} from '../types/app';
import {JeenexLogo, PlatformIcon} from './BrandLogo';
import {SafeAvatarImg} from './SafeAvatarImg';

export interface ShellActivityItem {
  id: string;
  title: string;
  detail: string;
  severity: 'error' | 'scheduled' | 'info';
  targetScreen: AppScreen;
}

interface AppShellProps {
  currentScreen: AppScreen;
  title: string;
  userName: string;
  userEmail?: string;
  userAvatarUrl?: string;
  showBackButton: boolean;
  hideBottomBar?: boolean;
  activityAlerts?: ShellActivityItem[];
  onBack: () => void;
  onNavigate: (screen: AppScreen) => void;
  children: ReactNode;
}

const SIDEBAR_NAV_ITEMS: {screen: AppScreen; label: string; icon: typeof Home}[] = [
  {screen: 'dashboard', label: 'Home', icon: Home},
  {screen: 'studio', label: 'Live Studio', icon: Radio},
  {screen: 'upload_video', label: 'Upload Video', icon: UploadCloud},
  {screen: 'upload_shorts', label: 'Shorts / Reels', icon: Clapperboard},
  {screen: 'recordings', label: 'Recordings', icon: Film},
  {screen: 'content', label: 'History', icon: History},
  {screen: 'schedule', label: 'Scheduled', icon: CalendarClock},
  {screen: 'analytics', label: 'Analytics', icon: BarChart3},
  {screen: 'connections', label: 'Platforms', icon: Link2},
  {screen: 'settings', label: 'Account & Settings', icon: Settings},
];

const MOBILE_NAV_ITEMS: {screen: AppScreen; shortLabel: string; icon: typeof Home}[] = [
  {screen: 'dashboard', shortLabel: 'Home', icon: Home},
  {screen: 'upload_video', shortLabel: 'Upload', icon: UploadCloud},
  {screen: 'studio', shortLabel: 'Live', icon: Radio},
  {screen: 'content', shortLabel: 'History', icon: History},
  {screen: 'settings', shortLabel: 'Account', icon: User},
];

function isNavActive(itemScreen: AppScreen, currentScreen: AppScreen): boolean {
  if (itemScreen === currentScreen) return true;
  if (
    itemScreen === 'studio' &&
    (currentScreen === 'broadcast' || currentScreen === 'live_completed')
  ) {
    return true;
  }
  if (
    itemScreen === 'upload_video' &&
    currentScreen === 'upload_shorts'
  ) {
    return false;
  }
  if (itemScreen === 'content' && currentScreen === 'history') {
    return true;
  }
  return false;
}

function isMobileNavActive(itemScreen: AppScreen, currentScreen: AppScreen): boolean {
  if (isNavActive(itemScreen, currentScreen)) return true;
  if (itemScreen === 'upload_video' && currentScreen === 'upload_shorts') return true;
  if (itemScreen === 'settings' && currentScreen === 'connections') return true;
  return false;
}

function LuminousWaveRibbon({position}: {position: 'top' | 'bottom'}) {
  return (
    <svg
      viewBox="0 0 800 180"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`pointer-events-none absolute left-0 right-0 h-28 w-full ${
        position === 'top' ? 'top-0 rotate-180 opacity-65' : 'bottom-0 opacity-90'
      }`}
    >
      <defs>
        <linearGradient id={`wave-glow-${position}-a`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#FF5500" stopOpacity="0" />
          <stop offset="35%" stopColor="#FF7A00" stopOpacity="0.65" />
          <stop offset="65%" stopColor="#FFB020" stopOpacity="0.85" />
          <stop offset="100%" stopColor="#FF4D00" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`wave-glow-${position}-b`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#FF3D00" stopOpacity="0" />
          <stop offset="50%" stopColor="#FF8800" stopOpacity="0.38" />
          <stop offset="100%" stopColor="#9333EA" stopOpacity="0" />
        </linearGradient>
        <filter id={`wave-blur-${position}`}>
          <feGaussianBlur stdDeviation="4" />
        </filter>
      </defs>
      <path
        d="M0,128 C160,65 320,165 500,112 C640,70 730,108 800,82 L800,180 L0,180 Z"
        fill={`url(#wave-glow-${position}-b)`}
      />
      <path
        d="M0,136 C190,78 360,158 545,98 C660,62 745,96 800,72"
        fill="none"
        stroke={`url(#wave-glow-${position}-a)`}
        strokeWidth="4.5"
        filter={`url(#wave-blur-${position})`}
      />
      <path
        d="M0,136 C190,78 360,158 545,98 C660,62 745,96 800,72"
        fill="none"
        stroke={`url(#wave-glow-${position}-a)`}
        strokeWidth="1.6"
      />
    </svg>
  );
}

export function AppShell({
  currentScreen,
  title,
  userName,
  userEmail,
  userAvatarUrl,
  showBackButton,
  hideBottomBar = false,
  activityAlerts = [],
  onBack,
  onNavigate,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const firstName = userName.trim().split(' ')[0] || 'Creator';
  const alertCount = activityAlerts.length;

  const handleNavClick = (screen: AppScreen) => {
    setMobileMenuOpen(false);
    setAlertsOpen(false);
    setAccountMenuOpen(false);
    onNavigate(screen);
  };

  return (
    <div className="studio-canvas relative min-h-dvh text-white lg:flex">
      {/* Persistent Luminous Ambient Wave Backdrop */}
      <div className="studio-app-glow-backdrop" aria-hidden="true">
        <div className="studio-wave-drift absolute inset-0">
          <LuminousWaveRibbon position="bottom" />
        </div>
      </div>

      {/* Desktop Glowing Dark Navy Sidebar Rail (Mockup Screen 1 Language) */}
      <aside className="relative z-20 hidden overflow-hidden lg:flex lg:w-[272px] lg:shrink-0 lg:flex-col lg:justify-between border-r border-[#FF7A00]/20 bg-[#060E23]/95 text-white shadow-[8px_0_32px_rgba(2,6,23,0.48)]">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-[radial-gradient(ellipse_at_top,rgba(255,106,0,0.22),transparent_70%)]" aria-hidden="true" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-44 bg-[radial-gradient(ellipse_at_bottom,rgba(255,106,0,0.26),transparent_68%)]" aria-hidden="true" />

        <div className="relative z-10">
          <div className="flex h-16 items-center px-5 border-b border-white/10">
            <button
              type="button"
              onClick={() => handleNavClick('dashboard')}
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] rounded-lg"
            >
              <JeenexLogo size="sm" />
            </button>
          </div>

          <div className="px-3.5 pt-4 pb-3">
            <nav className="space-y-1.5" aria-label="Primary Sidebar">
              {SIDEBAR_NAV_ITEMS.map(({screen, label, icon: Icon}) => {
                const active = isNavActive(screen, currentScreen);
                return (
                  <button
                    key={screen}
                    type="button"
                    onClick={() => handleNavClick(screen)}
                    className={`flex h-10 w-full items-center justify-between gap-2.5 rounded-xl px-3 text-[13px] font-bold cursor-pointer whitespace-nowrap ${
                      active
                        ? 'studio-drawer-row-active text-white'
                        : 'studio-drawer-row text-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-[#FF9529]'}`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{label}</span>
                    </span>
                    <ChevronRight
                      className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-white' : 'text-slate-400'}`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </nav>
          </div>
        </div>

        <div className="relative z-10 space-y-3 px-4 pb-5 pt-2 text-center">
          <div className="rounded-2xl border border-[#FF8533]/25 bg-[#0A1633]/80 p-3.5 backdrop-blur-xs">
            <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_16px_rgba(255,106,0,0.45)]">
              <Video className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <p className="font-display text-sm font-extrabold tracking-tight text-white">
              JEENEX <span className="text-[#FF6A00]">LIVE</span>
            </p>
            <p className="mt-0.5 text-[10px] font-medium text-slate-300">
              Multi-Platform Live &amp; Publishing
            </p>
            <div className="mt-2.5 flex items-center justify-center gap-2">
              <PlatformIcon platform="youtube" size="sm" />
              <PlatformIcon platform="facebook" size="sm" />
              <PlatformIcon platform="instagram" size="sm" />
            </div>
          </div>

          <p className="text-[10px] leading-relaxed text-slate-400">
            Created by <span className="font-semibold text-white">JEENEX.TECH</span>
            <br />
            Developed by <span className="font-semibold text-slate-200">JITENDRA GOVIND GOAR</span>
          </p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="relative z-10 flex min-h-dvh flex-1 flex-col min-w-0">
        {/* Top Glowing Dark Navy Bar */}
        <header className="sticky top-0 z-30 flex min-h-[56px] items-center justify-between gap-3 border-b border-white/10 bg-[#071026]/90 px-3.5 pt-[env(safe-area-inset-top)] text-white backdrop-blur-md shadow-[0_6px_24px_rgba(2,6,23,0.42)] sm:px-5 lg:h-16 lg:px-7">
          <div className="flex items-center gap-2.5 min-w-0">
            {showBackButton ? (
              <button
                type="button"
                onClick={onBack}
                aria-label="Go back"
                className="flex h-10 w-10 -ml-1.5 items-center justify-center rounded-xl text-white hover:bg-white/10 cursor-pointer shrink-0"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open studio navigation menu"
                className="flex h-10 w-10 -ml-1.5 items-center justify-center rounded-xl text-white hover:bg-white/10 lg:hidden cursor-pointer shrink-0"
              >
                <Menu className="h-5.5 w-5.5" />
              </button>
            )}

            {/* Mobile Logo / Inner Title */}
            <div className="lg:hidden min-w-0 flex-1">
              {!showBackButton ? (
                <JeenexLogo size="sm" />
              ) : (
                <h1 className="font-display text-base font-extrabold tracking-tight text-white truncate">
                  {title}
                </h1>
              )}
            </div>

            {/* Desktop Greeting or Screen Title */}
            <div className="hidden lg:block min-w-0">
              <h1 className="font-display text-lg font-extrabold tracking-tight text-white truncate">
                {currentScreen === 'dashboard'
                  ? `Welcome, ${firstName}`
                  : title}
              </h1>
            </div>
          </div>

          <div className="relative flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setAccountMenuOpen(false);
                setAlertsOpen((prev) => !prev);
              }}
              aria-label="Studio activity alerts"
              aria-expanded={alertsOpen}
              className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:border-[#FF6A00]/60 hover:bg-white/15 cursor-pointer lg:h-10 lg:w-10"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {alertCount > 0 ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-gradient-to-br from-[#FF8533] to-[#FF4D00] px-1 text-[10px] font-bold text-white tabular-nums shadow-[0_0_8px_rgba(255,106,0,0.6)]">
                  {alertCount}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#FF6A00] ring-2 ring-[#071026]"
                />
              )}
            </button>

            {alertsOpen && (
              <div
                role="dialog"
                aria-label="Recent studio notifications"
                className="absolute right-0 top-12 z-40 w-72 rounded-2xl border border-white/80 bg-white p-3.5 text-left text-[#0F172A] shadow-2xl sm:w-80"
              >
                <div className="mb-2 flex items-center justify-between">
                  <p className="font-display text-xs font-bold text-[#0A162E]">
                    Studio Activity
                  </p>
                  <button
                    type="button"
                    onClick={() => setAlertsOpen(false)}
                    aria-label="Close notifications"
                    className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-[#0A162E] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {activityAlerts.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" aria-hidden="true" />
                    <span>All clear. No pending warnings or failed jobs.</span>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {activityAlerts.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavClick(item.targetScreen)}
                        className="flex w-full items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-left hover:border-[#FF6A00]/60 cursor-pointer"
                      >
                        {item.severity === 'error' ? (
                          <AlertTriangle className="mt-0.5 h-4 w-4 text-rose-600 shrink-0" />
                        ) : (
                          <CalendarClock className="mt-0.5 h-4 w-4 text-[#FF6A00] shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-[#0F172A]">
                            {item.title}
                          </p>
                          <p className="line-clamp-2 text-[11px] text-slate-600">
                            {item.detail}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => handleNavClick('settings')}
              aria-label="Open Account Settings"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#FF8533]/50 bg-white/10 lg:hidden cursor-pointer overflow-hidden shadow-[0_0_12px_rgba(255,106,0,0.25)]"
            >
              <SafeAvatarImg
                src={userAvatarUrl}
                alt={userName}
                className="h-full w-full object-cover"
                fallback={
                  <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#FF7A00] to-[#FF4D00] text-xs font-extrabold text-white">
                    {userName.charAt(0).toUpperCase() || 'J'}
                  </span>
                }
              />
            </button>

            <div className="relative hidden lg:block">
              <button
                type="button"
                onClick={() => {
                  setAlertsOpen(false);
                  setAccountMenuOpen((prev) => !prev);
                }}
                aria-expanded={accountMenuOpen}
                aria-label="Account menu"
                className="flex items-center gap-2.5 rounded-xl border border-white/15 bg-white/10 px-2.5 py-1.5 text-left hover:border-[#FF6A00]/60 hover:bg-white/15 cursor-pointer"
              >
                <SafeAvatarImg
                  src={userAvatarUrl}
                  alt={userName}
                  className="h-8 w-8 rounded-full object-cover border border-[#FF8533]/60 shrink-0"
                  fallback={
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[#FF7A00] to-[#FF4D00] text-xs font-extrabold text-white shrink-0">
                      {userName.charAt(0).toUpperCase() || 'J'}
                    </span>
                  }
                />
                <div className="min-w-0">
                  <p className="max-w-[130px] truncate text-xs font-bold text-white">
                    {userName}
                  </p>
                  <p className="truncate text-[10px] text-slate-300">
                    Creator Account
                  </p>
                </div>
                <ChevronDown className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-12 z-40 w-56 rounded-2xl border border-white/80 bg-white p-2 text-[#0F172A] shadow-2xl"
                >
                  {userEmail && (
                    <p className="truncate border-b border-slate-100 px-3 py-2 text-[11px] text-slate-500">
                      {userEmail}
                    </p>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleNavClick('connections')}
                    className="mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-orange-50 hover:text-[#0A162E] cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 text-[#0A162E]" aria-hidden="true" />
                    Platform Connections
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleNavClick('settings')}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-orange-50 hover:text-[#0A162E] cursor-pointer"
                  >
                    <Settings className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                    Account Settings
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Screen Viewport over Luminous Dark Navy Canvas */}
        <main className={`relative z-10 flex-1 ${hideBottomBar ? 'pb-[max(1rem,env(safe-area-inset-bottom))]' : 'pb-[calc(74px+env(safe-area-inset-bottom))] lg:pb-8'}`}>
          <div className="mx-auto w-full max-w-6xl px-3.5 py-3 sm:px-5 sm:py-4 lg:px-7 lg:py-6">
            {children}

            <footer className="mt-5 border-t border-white/10 pt-3 text-center lg:hidden">
              <p className="text-[11px] font-medium text-slate-300/80">
                Created by <span className="font-bold text-[#FF8533]">JEENEX.TECH</span> · Developed by{' '}
                <span className="font-semibold text-white">JITENDRA GOVIND GOAR</span>
              </p>
            </footer>
          </div>
        </main>

        {/* Fixed Mobile Bottom Navigation Bar (Mockup Screen 2: Dark Navy + Glowing Orange Active Tile) */}
        {!hideBottomBar && (
          <nav
            aria-label="Mobile Navigation"
            className="fixed bottom-0 left-0 right-0 z-30 grid min-h-[64px] grid-cols-5 gap-1 rounded-t-2xl border-t border-[#FF8533]/25 bg-[#060E23]/95 px-1.5 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] text-white backdrop-blur-md shadow-[0_-10px_28px_rgba(2,6,23,0.65)] lg:hidden"
          >
            {MOBILE_NAV_ITEMS.map(({screen, shortLabel, icon: Icon}) => {
              const active = isMobileNavActive(screen, currentScreen);
              return (
                <button
                  key={screen}
                  type="button"
                  onClick={() => handleNavClick(screen)}
                  className={`flex min-h-[54px] flex-col items-center justify-center gap-0.5 rounded-xl text-[12px] leading-tight font-bold transition-all cursor-pointer ${
                    active
                      ? 'bg-gradient-to-b from-[#FF8000] to-[#FF4D00] text-white shadow-[0_6px_18px_rgba(255,106,0,0.52),inset_0_1px_0_rgba(255,255,255,0.3)]'
                      : 'text-slate-300 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className="h-[22px] w-[22px]" aria-hidden="true" />
                  <span className="truncate max-w-full px-0.5">{shortLabel}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* Mobile Full Studio Drawer — Exact Mockup Screen 1 */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Studio navigation drawer"
        >
          <div
            className="fixed inset-0 bg-[#020617]/75 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-[300px] max-w-[86vw] flex-col justify-between overflow-hidden border-r border-[#FF8533]/35 bg-gradient-to-b from-[#07112B] via-[#060E23] to-[#050A18] p-4 text-white shadow-[12px_0_40px_rgba(0,0,0,0.65)] overflow-y-auto">
            <LuminousWaveRibbon position="top" />
            <LuminousWaveRibbon position="bottom" />

            <div className="relative z-10">
              <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3.5">
                <JeenexLogo size="sm" />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:border-[#FF6A00]/60 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <nav className="space-y-2" aria-label="Mobile Drawer Navigation">
                {SIDEBAR_NAV_ITEMS.map(({screen, label, icon: Icon}) => {
                  const active = isNavActive(screen, currentScreen);
                  return (
                    <button
                      key={screen}
                      type="button"
                      onClick={() => handleNavClick(screen)}
                      className={`flex h-11 w-full items-center justify-between gap-3 rounded-xl px-3.5 text-sm font-bold cursor-pointer ${
                        active
                          ? 'studio-drawer-row-active text-white'
                          : 'studio-drawer-row text-white'
                      }`}
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon
                          className={`h-4.5 w-4.5 shrink-0 ${active ? 'text-white' : 'text-[#FF9529]'}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{label}</span>
                      </span>
                      <ChevronRight
                        className={`h-4 w-4 shrink-0 ${active ? 'text-white' : 'text-slate-300'}`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="relative z-10 mt-6 flex flex-col items-center border-t border-white/10 pt-4 text-center">
              <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_18px_rgba(255,106,0,0.55)]">
                <Video className="h-5 w-5" aria-hidden="true" />
              </div>
              <p className="font-display text-lg font-extrabold tracking-tight text-white">
                JEENEX <span className="text-[#FF6A00]">LIVE</span>
              </p>
              <p className="text-[11px] font-medium text-slate-200">
                Multi-Platform Live &amp; Publishing
              </p>
              <p className="mt-2 text-[10px] text-slate-400">
                Created by JEENEX.TECH · JITENDRA GOVIND GOAR
              </p>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
