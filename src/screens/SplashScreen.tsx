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
    }, 2200);
    return () => window.clearTimeout(timer);
  }, [onContinue]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-between bg-gradient-to-b from-[#0A1E4D] via-[#0B286B] to-[#0D47A1] px-6 py-10 text-white">
      <div className="h-6" aria-hidden="true" />

      <div className="flex flex-col items-center text-center">
        <JeenexLogo size="lg" showTagline />

        <div className="mt-8 flex items-center gap-4">
          <PlatformIcon platform="youtube" size="lg" />
          <PlatformIcon platform="facebook" size="lg" />
          <PlatformIcon platform="instagram" size="lg" />
        </div>

        <button
          type="button"
          onClick={onContinue}
          className="mt-10 inline-flex h-11 items-center gap-2 rounded-xl bg-[#FF6A00] px-6 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-[#E65F00] cursor-pointer"
        >
          Continue
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="text-center">
        <p className="text-xs font-medium text-slate-300">
          A <span className="font-semibold text-white">JEENEX.TECH</span> Product
        </p>
      </div>
    </div>
  );
}
