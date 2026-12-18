import {ReactNode, useState} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Bell,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clapperboard,
  Film,
  FolderKanban,
  History,
  Home,
  Link2,
  Menu,
  Radio,
  Settings,
  UploadCloud,
  User,
  X,
} from 'lucide-react';
import {AppScreen} from '../types/app';
import {JeenexLogo, PlatformIcon} from './BrandLogo';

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
  {screen: 'dashboard', label: 'Dashboard', icon: Home},
  {screen: 'studio', label: 'Go Live', icon: Radio},
  {screen: 'recordings', label: 'Recordings', icon: Film},
  {screen: 'upload_video', label: 'Upload Video', icon: UploadCloud},
  {screen: 'upload_shorts', label: 'Shorts / Reels', icon: Clapperboard},
  {screen: 'content', label: 'Content & History', icon: FolderKanban},
  {screen: 'schedule', label: 'Schedule', icon: CalendarClock},
  {screen: 'analytics', label: 'Analytics', icon: BarChart3},
  {screen: 'connections', label: 'Platform Connections', icon: Link2},
  {screen: 'settings', label: 'Account Settings', icon: Settings},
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
  if (itemScreen === 'content' && currentScreen === 'history') {
    return true;
  }
  return false;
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
    <div className="min-h-screen studio-canvas text-slate-100 lg:flex">
      {/* Desktop Midnight Sidebar Rail (Matches Reference 2) */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:justify-between bg-[#050C20]/95 border-r border-cyan-400/15 backdrop-blur-xl">
        <div>
          <div className="flex h-16 items-center px-5 border-b border-cyan-400/10">
            <button
              type="button"
              onClick={() => handleNavClick('dashboard')}
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] rounded-lg"
            >
              <JeenexLogo size="sm" />
            </button>
          </div>

          <div className="px-3.5 pt-4 pb-3">
            <nav className="space-y-1" aria-label="Primary Sidebar">
              {SIDEBAR_NAV_ITEMS.map(({screen, label, icon: Icon}) => {
                const active = isNavActive(screen, currentScreen);
                return (
                  <button
                    key={screen}
                    type="button"
                    onClick={() => handleNavClick(screen)}
                    className={`flex h-10 w-full items-center gap-3 rounded-xl px-3.5 text-[13px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white shadow-[0_6px_18px_rgba(255,106,0,0.38)]'
                        : 'text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>

        <div className="space-y-4 px-3.5 pb-4">
          {/* Promotional Studio Mini Card (Matches Reference 2 Sidebar) */}
          <button
            type="button"
            onClick={() => handleNavClick('studio')}
            className="group relative block w-full overflow-hidden rounded-2xl border border-cyan-400/25 bg-[#091536] p-3.5 text-left shadow-lg transition-transform hover:-translate-y-0.5 cursor-pointer"
          >
            <img
              src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-35 transition-opacity group-hover:opacity-45"
            />
            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-[#050C20]/95 via-[#181038]/75 to-[#E53935]/30"
              aria-hidden="true"
            />
            <div className="relative z-10">
              <p className="font-display text-sm font-bold leading-snug text-white">
                Go Live
              </p>
              <p className="text-[11px] font-medium text-slate-200">
                On Multiple Platforms
              </p>
              <div className="mt-3 flex items-center gap-2">
                <PlatformIcon platform="youtube" size="sm" />
                <PlatformIcon platform="facebook" size="sm" />
                <PlatformIcon platform="instagram" size="sm" />
              </div>
            </div>
          </button>

          {/* Official Footer Credit in Sidebar (Matches Reference 2) */}
          <div className="border-t border-white/10 pt-3 text-center text-[11px] leading-relaxed text-slate-400">
            <p className="font-display font-bold tracking-wide text-slate-200">
              JEENEX.TECH
            </p>
            <p className="text-slate-400">
              Created by <span className="text-slate-200 font-semibold">JEENEX.TECH</span>
            </p>
            <p className="text-slate-400">
              Developed by <span className="text-slate-200 font-semibold">JITENDRA GOVIND GOAR</span>
            </p>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-h-screen flex-1 flex-col min-w-0">
        {/* Top Studio Bar (52px mobile / 64px desktop) */}
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between gap-3 border-b border-cyan-400/15 bg-[#050C20]/92 px-3.5 text-white backdrop-blur-xl sm:px-5 lg:h-16 lg:px-7">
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
                className="flex h-10 w-10 -ml-1.5 items-center justify-center rounded-xl text-slate-200 hover:bg-white/10 lg:hidden cursor-pointer shrink-0"
              >
                <Menu className="h-5 w-5" />
              </button>
            )}

            {/* Mobile Logo on Dashboard, Screen Title on Inner Pages */}
            <div className="lg:hidden min-w-0">
              {!showBackButton ? (
                <JeenexLogo size="sm" />
              ) : (
                <h1 className="font-display text-base font-bold tracking-tight text-white truncate">
                  {title}
                </h1>
              )}
            </div>

            {/* Desktop Greeting or Screen Title */}
            <div className="hidden lg:block min-w-0">
              <h1 className="font-display text-lg font-bold tracking-tight text-white truncate">
                {currentScreen === 'dashboard'
                  ? `Welcome, ${firstName} \u{1F44B}`
                  : title}
              </h1>
            </div>
          </div>

          <div className="relative flex items-center gap-2 shrink-0">
            {/* Wired Activity & Alerts Popover */}
            <button
              type="button"
              onClick={() => {
                setAccountMenuOpen(false);
                setAlertsOpen((prev) => !prev);
              }}
              aria-label="Studio activity alerts"
              aria-expanded={alertsOpen}
              className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-200 hover:border-cyan-400/35 hover:bg-white/10 hover:text-white cursor-pointer lg:h-10 lg:w-10"
            >
              <Bell className="h-4 w-4" aria-hidden="true" />
              {alertCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#E53935] px-1 text-[10px] font-bold text-white tabular-nums">
                  {alertCount}
                </span>
              )}
            </button>

            {alertsOpen && (
              <div
                role="dialog"
                aria-label="Recent studio notifications"
                className="absolute right-0 top-12 z-40 w-72 rounded-2xl studio-glass p-3.5 text-left shadow-2xl sm:w-80"
              >
                <div className="mb-2 flex items-center justify-between">
                  <p className="font-display text-xs font-bold uppercase tracking-wider text-cyan-300">
                    Studio Activity
                  </p>
                  <button
                    type="button"
                    onClick={() => setAlertsOpen(false)}
                    aria-label="Close notifications"
                    className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                {activityAlerts.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 p-3 text-xs text-slate-300">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
                    <span>No pending warnings or failed jobs.</span>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {activityAlerts.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavClick(item.targetScreen)}
                        className="flex w-full items-start gap-2.5 rounded-xl border border-white/10 bg-[#050D22]/80 p-2.5 text-left hover:border-cyan-400/40 cursor-pointer"
                      >
                        {item.severity === 'error' ? (
                          <AlertTriangle className="mt-0.5 h-4 w-4 text-[#E53935] shrink-0" />
                        ) : (
                          <CalendarClock className="mt-0.5 h-4 w-4 text-[#FF6A00] shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-white">
                            {item.title}
                          </p>
                          <p className="line-clamp-2 text-[11px] text-slate-400">
                            {item.detail}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Mobile Avatar Trigger -> Account Settings */}
            <button
              type="button"
              onClick={() => handleNavClick('settings')}
              aria-label="Open Account Settings"
              className="flex h-9 w-9 items-center justify-center rounded-full border border-cyan-400/35 bg-white/5 lg:hidden cursor-pointer overflow-hidden"
            >
              {userAvatarUrl ? (
                <img
                  src={userAvatarUrl}
                  alt={userName}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#0D6EFD] to-[#0099FF] text-xs font-bold text-white">
                  {userName.charAt(0).toUpperCase() || 'J'}
                </span>
              )}
            </button>

            {/* Desktop Account Dropdown Trigger (Matches Reference 2 Header) */}
            <div className="relative hidden lg:block">
              <button
                type="button"
                onClick={() => {
                  setAlertsOpen(false);
                  setAccountMenuOpen((prev) => !prev);
                }}
                aria-expanded={accountMenuOpen}
                aria-label="Account menu"
                className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-left hover:border-cyan-400/35 hover:bg-white/10 cursor-pointer"
              >
                {userAvatarUrl ? (
                  <img
                    src={userAvatarUrl}
                    alt={userName}
                    className="h-8 w-8 rounded-full object-cover border border-cyan-400/40 shrink-0"
                  />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[#0D6EFD] to-[#0099FF] text-xs font-bold text-white shrink-0">
                    {userName.charAt(0).toUpperCase() || 'J'}
                  </span>
                )}
                <div className="min-w-0">
                  <p className="max-w-[130px] truncate text-xs font-bold text-white">
                    {userName}
                  </p>
                  <p className="truncate text-[10px] text-slate-400">
                    Creator Account
                  </p>
                </div>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-12 z-40 w-56 rounded-2xl studio-glass p-2 shadow-2xl"
                >
                  {userEmail && (
                    <p className="truncate border-b border-white/10 px-3 py-2 text-[11px] text-slate-400">
                      {userEmail}
                    </p>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleNavClick('connections')}
                    className="mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                    Platform Connections
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleNavClick('settings')}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
                  >
                    <Settings className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                    Account Settings
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Screen Viewport */}
        <main className={`flex-1 ${hideBottomBar ? 'pb-6' : 'pb-20 lg:pb-7'}`}>
          <div className="mx-auto w-full max-w-6xl px-3.5 py-4 sm:px-5 lg:px-7 lg:py-5">
            {children}

            {/* Clean Mobile Footer Credit (Desktop already shows credit in Sidebar like Reference 2) */}
            <footer className="mt-8 border-t border-white/10 pt-4 text-center lg:hidden">
              <p className="text-[11px] font-medium text-slate-400">
                Created by <span className="font-bold text-[#FF6A00]">JEENEX.TECH</span> | Developed by{' '}
                <span className="font-semibold text-slate-200">JITENDRA GOVIND GOAR</span>
              </p>
            </footer>
          </div>
        </main>

        {/* Fixed Mobile Bottom Navigation Bar (56px, exact Reference 1 & Reference 2 tabs) */}
        {!hideBottomBar && (
          <nav
            aria-label="Mobile Navigation"
            className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-5 border-t border-cyan-400/20 bg-[#050C20]/96 backdrop-blur-xl lg:hidden"
          >
            {MOBILE_NAV_ITEMS.map(({screen, shortLabel, icon: Icon}) => {
              const active = isNavActive(screen, currentScreen);
              return (
                <button
                  key={screen}
                  type="button"
                  onClick={() => handleNavClick(screen)}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                    active ? 'text-[#FF7A18]' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  <span className="truncate max-w-full px-1">{shortLabel}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* Mobile Full Studio Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Studio navigation drawer"
        >
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col justify-between bg-[#050C20] border-r border-cyan-400/20 p-4 text-white shadow-2xl overflow-y-auto">
            <div>
              <div className="flex items-center justify-between border-b border-white/10 pb-3 mb-4">
                <JeenexLogo size="sm" />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <nav className="space-y-1">
                {SIDEBAR_NAV_ITEMS.map(({screen, label, icon: Icon}) => {
                  const active = isNavActive(screen, currentScreen);
                  return (
                    <button
                      key={screen}
                      type="button"
                      onClick={() => handleNavClick(screen)}
                      className={`flex h-11 w-full items-center gap-3 rounded-xl px-3.5 text-sm font-semibold cursor-pointer ${
                        active
                          ? 'bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white'
                          : 'text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <p className="mt-4 border-t border-white/10 pt-3 text-[11px] text-slate-400">
              Created by JEENEX.TECH · Developed by JITENDRA GOVIND GOAR
            </p>
          </aside>
        </div>
      )}
    </div>
  );
}
