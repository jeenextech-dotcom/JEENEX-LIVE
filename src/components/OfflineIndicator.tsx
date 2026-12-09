import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/usePWAInstall';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 left-4 z-50 flex items-center gap-2 rounded-xl bg-[#0A1E4D] px-3.5 py-2 text-xs font-semibold text-white shadow-lg border border-[#FF6A00]/50 lg:bottom-5 lg:left-6"
    >
      <WifiOff className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
      <span>Offline Mode — Drafts stay local; live streams &amp; uploads require internet.</span>
    </div>
  );
}
