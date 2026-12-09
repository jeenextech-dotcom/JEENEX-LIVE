import {ReactNode} from 'react';
import {
  ArrowLeft,
  CalendarClock,
  FolderKanban,
  History,
  Home,
  Radio,
  Settings,
  UploadCloud,
  UserCircle2,
  Video,
} from 'lucide-react';
import {AppScreen} from '../types/app';
import {JeenexLogo} from './BrandLogo';
import {PWAInstallButton} from './PWAInstallButton';

interface AppShellProps {
  currentScreen: AppScreen;
  title: string;
  userName: string;
  userEmail?: string;
  showBackButton: boolean;
  hideBottomBar?: boolean;
  onBack: () => void;
  onNavigate: (screen: AppScreen) => void;
  children: ReactNode;
}

const SIDEBAR_NAV_ITEMS: {screen: AppScreen; label: string; icon: typeof Home}[] = [
  {screen: 'dashboard', label: 'Dashboard', icon: Home},
  {screen: 'studio', label: 'Live Studio', icon: Video},
  {screen: 'upload_video', label: 'Upload Video', icon: UploadCloud},
  {screen: 'upload_shorts', label: 'Shorts / Reels', icon: Radio},
  {screen: 'content', label: 'My Content & History', icon: FolderKanban},
  {screen: 'schedule', label: 'Live Schedule', icon: CalendarClock},
  {screen: 'history', label: 'Broadcast Logs', icon: History},
  {screen: 'settings', label: 'Settings', icon: Settings},
];

const MOBILE_NAV_ITEMS: {screen: AppScreen; shortLabel: string; icon: typeof Home}[] = [
  {screen: 'dashboard', shortLabel: 'Home', icon: Home},
  {screen: 'studio', shortLabel: 'Go Live', icon: Radio},
  {screen: 'upload_video', shortLabel: 'Upload', icon: UploadCloud},
  {screen: 'content', shortLabel: 'Content', icon: FolderKanban},
  {screen: 'settings', shortLabel: 'Settings', icon: Settings},
];

function isNavActive(itemScreen: AppScreen, currentScreen: AppScreen): boolean {
  if (itemScreen === currentScreen) return true;
  if (
    itemScreen === 'studio' &&
    (currentScreen === 'broadcast' || currentScreen === 'live_completed')
  ) {
    return true;
  }
  if (itemScreen === 'upload_video' && currentScreen === 'upload_shorts') {
    return false;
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
  showBackButton,
  hideBottomBar = false,
  onBack,
  onNavigate,
  children,
}: AppShellProps) {
  return (
    <div className="min-h-screen bg-[#F4F6FA] text-slate-900 lg:flex">
      {/* Desktop Sidebar Rail */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:justify-between bg-[#0A1E4D] text-white border-r border-white/10">
        <div>
          <div className="flex h-16 items-center px-6 border-b border-white/10">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] rounded-md"
            >
              <JeenexLogo size="sm" />
            </button>
          </div>

          <div className="p-4">
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              className="mb-5 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#E65F00] cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              Go Live
            </button>

            <nav className="space-y-1" aria-label="Primary Sidebar">
              {SIDEBAR_NAV_ITEMS.map(({screen, label, icon: Icon}) => {
                const active = isNavActive(screen, currentScreen);
                return (
                  <button
                    key={screen}
                    type="button"
                    onClick={() => onNavigate(screen)}
                    className={`flex h-11 w-full items-center gap-3 rounded-xl px-3.5 text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#0D47A1] text-white'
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

        <div className="border-t border-white/10 p-4">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-white/10 transition-colors cursor-pointer"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#0D47A1] text-sm font-bold text-white shrink-0">
              {userName.charAt(0).toUpperCase() || 'J'}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-white">{userName}</p>
              <p className="truncate text-xs text-slate-300">
                {userEmail || 'JEENEX.TECH · Studio'}
              </p>
            </div>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-h-screen flex-1 flex-col">
        {/* Compact Deep Navy Mobile / Top Header (52px) */}
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between gap-3 bg-[#0A1E4D] px-4 text-white shadow-sm lg:h-16 lg:px-8">
          <div className="flex items-center gap-2.5 min-w-0">
            {showBackButton ? (
              <button
                type="button"
                onClick={onBack}
                aria-label="Go back"
                className="flex h-11 w-11 -ml-2 items-center justify-center rounded-xl text-white hover:bg-white/10 cursor-pointer shrink-0"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
            ) : (
              <div className="lg:hidden">
                <JeenexLogo size="sm" />
              </div>
            )}

            <h1
              className={`font-display text-base font-semibold tracking-tight text-white truncate ${
                !showBackButton ? 'hidden lg:block lg:text-lg' : 'lg:text-lg'
              }`}
            >
              {title}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton variant="header" />
            {currentScreen === 'studio' && (
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                aria-label="Open stream settings"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-white hover:bg-white/10 cursor-pointer"
              >
                <Settings className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              aria-label="Open profile and settings"
              className="flex h-11 items-center gap-2 rounded-xl px-2 text-xs font-medium text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <UserCircle2 className="h-5 w-5 text-white" aria-hidden="true" />
              <span className="hidden sm:inline max-w-[120px] truncate">{userName}</span>
            </button>
          </div>
        </header>

        {/* Scrollable Screen Viewport */}
        <main
          className={`flex-1 ${
            hideBottomBar ? 'pb-6' : 'pb-20 lg:pb-10'
          }`}
        >
          <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
            {children}
          </div>
        </main>

        {/* Mobile Bottom Navigation Bar (56px, <= 15% aggregate sticky height with 52px header) */}
        {!hideBottomBar && (
          <nav
            aria-label="Mobile Navigation"
            className="fixed bottom-0 left-0 right-0 z-30 grid h-14 grid-cols-5 border-t border-slate-200 bg-white/95 backdrop-blur-md lg:hidden"
          >
            {MOBILE_NAV_ITEMS.map(({screen, shortLabel, icon: Icon}) => {
              const active =
                isNavActive(screen, currentScreen) ||
                (screen === 'upload_video' && currentScreen === 'upload_shorts');
              return (
                <button
                  key={screen}
                  type="button"
                  onClick={() => onNavigate(screen)}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                    active ? 'text-[#FF6A00]' : 'text-slate-500 hover:text-[#0A1E4D]'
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
    </div>
  );
}
