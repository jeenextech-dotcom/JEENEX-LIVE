import {useState} from 'react';
import {Download, Share, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export function PWAInstallButton({variant = 'header'}: PWAInstallButtonProps) {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) {
    if (variant === 'card') {
      return (
        <div className="rounded-xl border border-[#0D47A1]/20 bg-[#0D47A1]/5 px-4 py-3 text-xs font-semibold text-[#0D47A1]">
          JEENEX LIVE is installed in standalone app mode.
        </div>
      );
    }
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuideModal(true);
  };

  if (variant === 'header' && !isInstallable && !isIOS) {
    return null;
  }

  return (
    <>
      {variant === 'header' ? (
        <button
          type="button"
          onClick={() => void handleClick()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#FF6A00] px-3 text-xs font-bold text-white shadow-xs transition-colors hover:bg-[#E65F00] cursor-pointer shrink-0"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Install JEENEX LIVE</span>
          <span className="sm:hidden">Install</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void handleClick()}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white shadow-xs transition-colors hover:bg-[#E65F00] cursor-pointer"
        >
          <Smartphone className="h-4 w-4" aria-hidden="true" />
          {isInstallable
            ? 'Install JEENEX LIVE'
            : isIOS
              ? 'Install on iPhone / iPad (Safari Guide)'
              : 'Install JEENEX LIVE (PWA Guide)'}
        </button>
      )}

      {showGuideModal && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/65 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
        >
          <div className="w-full max-w-md rounded-t-3xl bg-white p-6 text-slate-900 shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="JEENEX LIVE App Icon"
                  className="h-12 w-12 rounded-xl object-contain shrink-0"
                />
                <div>
                  <h2
                    id="pwa-install-guide-title"
                    className="font-display text-base font-bold text-[#0A1E4D]"
                  >
                    Install JEENEX LIVE App
                  </h2>
                  <p className="text-xs text-slate-500">
                    Standalone mobile &amp; desktop app experience
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install instructions"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs leading-relaxed text-slate-600">
              {isIOS ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                  <p className="font-bold text-[#0A1E4D]">
                    iOS Safari — Add to Home Screen:
                  </p>
                  <p className="flex items-center gap-1.5">
                    1. Tap the <Share className="inline h-3.5 w-3.5 text-[#0D47A1]" />{' '}
                    <strong>Share</strong> button in Safari&apos;s toolbar.
                  </p>
                  <p>
                    2. Scroll down and select <strong>Add to Home Screen</strong>.
                  </p>
                  <p>
                    3. Tap <strong>Add</strong> to launch JEENEX LIVE in standalone full-screen mode.
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                  <p className="font-bold text-[#0A1E4D]">
                    Android Chrome / Desktop Browser Install:
                  </p>
                  <p>
                    1. Open browser menu (<strong>⋮</strong>) in Chrome or Edge.
                  </p>
                  <p>
                    2. Select <strong>Install App</strong> or <strong>Add to Home Screen</strong>.
                  </p>
                  <p className="text-[11px] text-slate-500">
                    When served directly over HTTPS outside an embedded preview frame, Chrome triggers the instant native install prompt automatically.
                  </p>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="mt-5 h-11 w-full rounded-xl bg-[#0D47A1] text-xs font-bold text-white hover:bg-[#0A1E4D] cursor-pointer"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
}
