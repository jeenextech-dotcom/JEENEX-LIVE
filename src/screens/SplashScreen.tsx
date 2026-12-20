import {useEffect, useRef, useState} from 'react';
import {ChevronRight, Rocket, Settings} from 'lucide-react';
import {buildSplashScene} from '../components/splash3d/buildSplashScene';

interface SplashScreenProps {
  onContinue: () => void;
}

export function SplashScreen({onContinue}: SplashScreenProps) {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    let controller: ReturnType<typeof buildSplashScene> | null = null;
    try {
      controller = buildSplashScene(mount, () => {
        setWebglUnavailable(true);
      });
    } catch {
      setWebglUnavailable(true);
    }

    return () => {
      controller?.dispose();
    };
  }, []);

  return (
    <div
      className="relative flex h-[100dvh] w-full items-center justify-center overflow-hidden select-none text-white"
      style={{
        background:
          'radial-gradient(ellipse 90% 60% at 50% 18%, #072258 0%, #030b1f 58%, #020612 100%)',
      }}
    >
      {/* Responsive 9:16 Portrait Stage (Full-bleed on phones, sleek centered 9:16 on tablets/desktop) */}
      <div className="relative h-full w-full md:h-[min(100dvh,920px)] md:w-auto md:aspect-[9/16] md:max-w-[520px] md:rounded-[28px] md:border md:border-[#00b4ff]/25 md:shadow-[0_30px_90px_rgba(0,0,0,0.85),0_0_50px_rgba(255,106,0,0.16)] overflow-hidden bg-[#030a1e]">
        {/* Isolated Full-Viewport WebGL 3D Canvas Container */}
        <div
          ref={canvasMountRef}
          className="absolute inset-0 h-full w-full"
          aria-label="Interactive 3D JEENEX LIVE studio splash scene"
        />

        {/* Emergency Fallback Only When WebGL Is Unavailable */}
        {webglUnavailable && (
          <img
            src="/assets/aistudio/a_detailed_3d_neon_glossy_promotional_app_splash_p_7791609c.png"
            alt="JEENEX LIVE 3D Studio"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
          />
        )}

        {/* Accessible semantic markers for the 3D logo & connected platforms */}
        <div className="sr-only">
          <h1>JEENEX LIVE</h1>
          <span aria-label="YouTube">YouTube</span>
          <span aria-label="Facebook">Facebook</span>
          <span aria-label="Instagram">Instagram</span>
        </div>

        {/* Subtle bottom contrast vignette strictly below the rotating 3D pedestal */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[28%]"
          style={{
            background:
              'linear-gradient(180deg, rgba(2,6,18,0) 0%, rgba(2,6,18,0.44) 42%, rgba(1,4,14,0.88) 100%)',
          }}
        />

        {/* Semantic Bottom Action Overlay (exact reference hierarchy, zero overlap with 3D pedestal) */}
        <div className="absolute inset-x-0 bottom-0 z-10 flex flex-col items-center gap-2 min-[380px]:gap-2.5 px-3.5 pt-1 pb-[max(0.65rem,env(safe-area-inset-bottom))]">
          {/* Tagline Capsule */}
          <div
            className="rounded-full border border-[#FF8C1A]/95 px-5 py-1.5 min-[380px]:px-6 min-[380px]:py-1.5"
            style={{
              backgroundColor: 'rgba(3, 10, 30, 0.94)',
              boxShadow:
                '0 0 20px rgba(255, 116, 0, 0.42), inset 0 1px 0 rgba(255, 224, 178, 0.25)',
            }}
          >
            <p className="whitespace-nowrap font-display text-[14.5px] min-[380px]:text-[16.5px] font-extrabold italic leading-none tracking-tight text-white">
              One App. <span className="text-[#FF8C1A]">Live Everywhere.</span>
            </p>
          </div>

          {/* Primary Orange Glossy CTA Button */}
          <button
            type="button"
            onClick={onContinue}
            className="relative flex w-full max-w-[356px] min-h-[46px] min-[380px]:min-h-[52px] items-center overflow-hidden rounded-full border border-[#FFD166]/95 px-4 min-[380px]:px-5 py-2 min-[380px]:py-2.5 text-white transition-transform duration-150 active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFD166] cursor-pointer"
            style={{
              background:
                'linear-gradient(180deg, #FFA726 0%, #FF6B00 50%, #DC3500 100%)',
              boxShadow:
                '0 8px 28px rgba(255, 94, 0, 0.68), 0 0 24px rgba(255, 138, 0, 0.44), inset 0 2px 2px rgba(255, 240, 200, 0.56), inset 0 -3px 6px rgba(135, 24, 0, 0.46)',
            }}
          >
            {/* Subtle animated light shimmer sweep */}
            <span
              className="welcome-cta-shimmer pointer-events-none absolute inset-y-0 left-0 w-16 bg-gradient-to-r from-transparent via-white/40 to-transparent"
              aria-hidden="true"
            />
            <svg
              viewBox="0 0 30 22"
              className="relative z-10 h-5 w-7 shrink-0 text-white"
              fill="none"
              aria-hidden="true"
            >
              <rect
                x="1.5"
                y="2.5"
                width="18.5"
                height="17"
                rx="3.5"
                stroke="currentColor"
                strokeWidth="2.2"
              />
              <path
                d="M20 8L27.5 4.2a1 1 0 0 1 1.4.9v11.8a1 1 0 0 1-1.4.9L20 14V8Z"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />
            </svg>
            <span
              className="relative z-10 mx-2.5 min-[380px]:mx-3 h-5 min-[380px]:h-6 w-px shrink-0 bg-white/45"
              aria-hidden="true"
            />
            <span className="relative z-10 flex-1 whitespace-nowrap text-center font-display text-[16px] min-[380px]:text-[18.5px] font-extrabold tracking-tight text-white drop-shadow-[0_2px_3px_rgba(80,15,0,0.55)]">
              Enter Creator Studio
            </span>
            <ChevronRight
              className="relative z-10 h-5 w-5 min-[380px]:h-6 min-[380px]:w-6 shrink-0 stroke-[3] text-white drop-shadow-[0_1px_2px_rgba(80,15,0,0.45)]"
              aria-hidden="true"
            />
          </button>

          {/* Brand Credit Footer Capsule */}
          <footer
            className="w-full max-w-[376px] rounded-full border border-[#FF851A]/95 px-3 py-1.5 min-[380px]:px-4 min-[380px]:py-2"
            style={{
              backgroundColor: 'rgba(3, 10, 30, 0.94)',
              boxShadow:
                '0 0 22px rgba(255, 112, 0, 0.36), inset 0 1px 0 rgba(255, 210, 150, 0.2)',
            }}
          >
            <div className="flex items-center justify-between gap-1.5 min-[380px]:gap-2">
              <div className="flex items-center gap-1.5 min-w-0 shrink-0">
                <Rocket
                  className="h-4 w-4 min-[380px]:h-5 min-[380px]:w-5 shrink-0 text-[#FF8C1A]"
                  aria-hidden="true"
                />
                <div className="leading-tight min-w-0">
                  <span className="block text-[8.5px] min-[380px]:text-[10px] font-medium text-slate-200">
                    Created by
                  </span>
                  <span className="block whitespace-nowrap font-display text-[10.5px] min-[380px]:text-[12.5px] font-extrabold italic tracking-tight text-[#FF8C1A]">
                    JEENEX.TECH
                  </span>
                </div>
              </div>

              <span className="h-6 min-[380px]:h-7 w-px shrink-0 bg-white/30" aria-hidden="true" />

              <div className="flex items-center gap-1.5 min-w-0 shrink">
                <Settings
                  className="h-4 w-4 min-[380px]:h-5 min-[380px]:w-5 shrink-0 text-[#FF8C1A]"
                  aria-hidden="true"
                />
                <div className="leading-tight min-w-0">
                  <span className="block text-[8.5px] min-[380px]:text-[10px] font-medium text-slate-200">
                    Developed by
                  </span>
                  <span className="block whitespace-nowrap font-display text-[8.75px] min-[380px]:text-[10.25px] font-extrabold tracking-tight text-white">
                    JITENDRA GOVIND GOAR
                  </span>
                </div>
              </div>
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
