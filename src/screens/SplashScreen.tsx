import {useEffect} from 'react';
import {ArrowRight} from 'lucide-react';
import {JeenexLogo, PlatformIcon} from '../components/BrandLogo';

interface SplashScreenProps {
  onContinue: () => void;
}

export function SplashScreen({onContinue}: SplashScreenProps) {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      onContinue();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [onContinue]);

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-between overflow-hidden studio-canvas px-6 py-10 text-white">
      <img
        src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-luminosity"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#040B1D]/85 via-[#071330]/80 to-[#040B1D]/95"
        aria-hidden="true"
      />

      <div className="relative z-10 h-6" aria-hidden="true" />

      <div className="relative z-10 flex flex-col items-center text-center">
        <JeenexLogo size="lg" showTagline />

        <p className="mt-2 text-xs font-medium tracking-wide text-slate-300 sm:text-sm">
          Create · Go Live · Upload · Publish on YouTube, Facebook &amp; Instagram
        </p>

        <div className="mt-7 flex items-center gap-4">
          <PlatformIcon platform="youtube" size="lg" />
          <PlatformIcon platform="facebook" size="lg" />
          <PlatformIcon platform="instagram" size="lg" />
        </div>

        <button
          type="button"
          onClick={onContinue}
          className="btn-studio-orange mt-10 inline-flex h-11 items-center gap-2 rounded-xl px-7 text-sm font-bold cursor-pointer"
        >
          <span>Enter Creator Studio</span>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <footer className="relative z-10 text-center">
        <p className="text-xs font-medium text-slate-300">
          Created by <span className="font-bold text-[#FF6A00]">JEENEX.TECH</span> | Developed by{' '}
          <span className="font-semibold text-white">JITENDRA GOVIND GOAR</span>
        </p>
      </footer>
    </div>
  );
}
