import {useEffect} from 'react';
import {ArrowRight, ChevronRight, Rocket, Settings} from 'lucide-react';
import {JeenexLogo, PlatformIcon} from '../components/BrandLogo';

interface SplashScreenProps {
  onContinue: () => void;
}

export function SplashScreen({onContinue}: SplashScreenProps) {
  useEffect(() => {
    // Preserve desktop 2s auto-splash behavior while letting mobile users enjoy the animated welcome screen and tap Enter Creator Studio
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return;
    }
    const timer = window.setTimeout(() => {
      onContinue();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [onContinue]);

  return (
    <>
      {/* MOBILE WELCOME SCREEN (< 768px) */}
      <div className="relative flex md:hidden h-[100dvh] w-full flex-col items-center justify-between overflow-hidden bg-[#040B1D] px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.7rem,env(safe-area-inset-bottom))] text-white select-none">
        {/* Layer 0: Exact Studio Background Image (Mic, Studio LED Light, LIVE Camera, Clapperboard, Stage) */}
        <img
          src="/assets/aistudio/Neon_Live_Broadcast_Studio_Template_a90a8d5f.png"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
        />

        {/* Layer 1: Continuous Lightweight Animated Lighting Overlays */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
          {/* Slow-moving luminous edge waves */}
          <div
            className="welcome-edge-wave-left absolute -left-10 top-[14%] h-[58%] w-24 rounded-full blur-2xl mix-blend-screen"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(0,198,255,0.42) 0%, rgba(255,106,0,0.22) 55%, transparent 75%)',
            }}
          />
          <div
            className="welcome-edge-wave-right absolute -right-10 top-[22%] h-[58%] w-24 rounded-full blur-2xl mix-blend-screen"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(255,122,24,0.34) 0%, rgba(56,189,248,0.3) 55%, transparent 75%)',
            }}
          />

          {/* Continuous animated blue & orange neon light trails */}
          <div
            className="welcome-trail-blue absolute -left-[12%] top-[4%] h-36 w-[115%] rounded-full blur-xl mix-blend-screen"
            style={{
              background:
                'linear-gradient(105deg, transparent 10%, rgba(0,212,255,0.42) 40%, rgba(56,189,248,0.16) 68%, transparent 90%)',
            }}
          />
          <div
            className="welcome-trail-orange absolute -right-[10%] top-[42%] h-32 w-[110%] rounded-full blur-xl mix-blend-screen"
            style={{
              background:
                'linear-gradient(255deg, transparent 12%, rgba(255,122,24,0.38) 42%, rgba(255,170,51,0.16) 68%, transparent 90%)',
            }}
          />

          {/* Studio LED grid light gentle pulse (top-right) */}
          <div
            className="welcome-led-pulse absolute right-[2%] top-[2%] h-28 w-28 rounded-full blur-xl mix-blend-screen"
            style={{
              background:
                'radial-gradient(circle, rgba(255,210,102,0.72) 0%, rgba(255,122,24,0.34) 48%, transparent 74%)',
            }}
          />

          {/* Subtle moving light reflections around microphone (left) & camera/clapperboard (right) */}
          <div
            className="welcome-equip-glint-left absolute left-[3%] top-[16%] h-28 w-20 rounded-full blur-lg mix-blend-screen"
            style={{
              background:
                'linear-gradient(135deg, transparent 20%, rgba(125,211,252,0.58) 50%, transparent 80%)',
            }}
          />
          <div
            className="welcome-equip-glint-right absolute right-[3%] top-[23%] h-36 w-20 rounded-full blur-lg mix-blend-screen"
            style={{
              background:
                'linear-gradient(225deg, transparent 20%, rgba(255,153,51,0.55) 48%, rgba(56,189,248,0.38) 68%, transparent 85%)',
            }}
          />

          {/* Bottom circular stage platform subtle rotating light reflection */}
          <div className="absolute bottom-[13%] left-1/2 -translate-x-1/2 w-[92%] max-w-[360px] h-24 flex items-center justify-center">
            <div className="w-full aspect-square scale-y-[0.26] flex items-center justify-center">
              <div
                className="welcome-stage-orbit h-full w-full rounded-full mix-blend-screen"
                style={{
                  background:
                    'conic-gradient(from 0deg, rgba(0,212,255,0.68) 0deg, transparent 70deg, rgba(255,122,24,0.74) 175deg, transparent 250deg, rgba(56,189,248,0.62) 340deg, rgba(0,212,255,0.68) 360deg)',
                  WebkitMask:
                    'radial-gradient(farthest-side, transparent calc(100% - 10px), #fff calc(100% - 4px), transparent 100%)',
                  mask: 'radial-gradient(farthest-side, transparent calc(100% - 10px), #fff calc(100% - 4px), transparent 100%)',
                }}
              />
            </div>
          </div>
        </div>

        {/* Layer 2: Upper & Center Hero Content (sized to keep mic, LED light, LIVE camera & clapperboard visible) */}
        <div className="relative z-10 flex w-full max-w-[270px] flex-1 flex-col items-center justify-center pt-2 text-center">
          {/* Original JEENEX Logo inside dual-tone neon halo */}
          <div className="relative flex items-center justify-center">
            <svg
              viewBox="0 0 180 180"
              className="welcome-halo-pulse pointer-events-none absolute -inset-7 h-[calc(100%+3.5rem)] w-[calc(100%+3.5rem)]"
              fill="none"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="jeenexHaloBlue" x1="0%" y1="15%" x2="55%" y2="85%">
                  <stop offset="0%" stopColor="#00D4FF" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#0066FF" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="jeenexHaloOrange" x1="100%" y1="20%" x2="45%" y2="90%">
                  <stop offset="0%" stopColor="#FF9E1B" stopOpacity="0.95" />
                  <stop offset="100%" stopColor="#FF5500" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                d="M 88 14 A 76 76 0 0 0 28 138"
                stroke="url(#jeenexHaloBlue)"
                strokeWidth="3.5"
                strokeLinecap="round"
              />
              <path
                d="M 96 16 A 74 74 0 0 1 154 134"
                stroke="url(#jeenexHaloOrange)"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </svg>

            <div className="relative h-[106px] w-[106px] min-[380px]:h-[120px] min-[380px]:w-[120px] overflow-hidden rounded-[24px] border-2 border-[#FF8533] bg-white shadow-[0_0_26px_rgba(255,106,0,0.68),0_0_46px_rgba(56,189,248,0.34)]">
              <img
                src="/jeenex-logo.png"
                alt="JEENEX LIVE Logo"
                className="h-full w-full scale-[1.06] object-contain"
              />
            </div>
          </div>

          {/* Title + Signature Curved Orange Swoop */}
          <div className="mt-3 flex items-center justify-center">
            <h1 className="font-display text-[28px] min-[380px]:text-[32px] font-black italic leading-none tracking-tight drop-shadow-[0_4px_12px_rgba(0,0,0,0.85)]">
              <span className="text-white">JEENEX </span>
              <span className="text-[#FF6A00]">LIVE</span>
            </h1>
            <svg
              viewBox="0 0 26 36"
              className="-ml-1.5 h-8 w-6 text-[#FF6A00] drop-shadow-[0_0_10px_rgba(255,106,0,0.65)]"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M2 3c12 2 21 9 21 17s-9 13-21 14c9-4 15-8 15-14S11 7 2 3Z" />
            </svg>
          </div>

          {/* Tagline Capsule */}
          <div className="mt-2 rounded-full border border-[#FF8533]/85 bg-[#05102B]/80 px-4 py-1 shadow-[0_0_16px_rgba(255,106,0,0.28)] backdrop-blur-sm">
            <p className="font-display text-[13px] min-[380px]:text-[14.5px] font-bold italic tracking-tight text-white">
              One App. <span className="text-[#FF7A18]">Live Everywhere.</span>
            </p>
          </div>

          {/* Platform Icons Row */}
          <div className="mt-4 min-[380px]:mt-5 flex items-center justify-center gap-3.5">
            <div className="rounded-[15px] shadow-[0_6px_18px_rgba(229,57,53,0.45)] ring-1 ring-white/15">
              <PlatformIcon platform="youtube" size="lg" />
            </div>
            <div className="rounded-[15px] shadow-[0_6px_18px_rgba(24,119,242,0.45)] ring-1 ring-white/15">
              <PlatformIcon platform="facebook" size="lg" />
            </div>
            <div className="rounded-[15px] shadow-[0_6px_18px_rgba(225,48,108,0.45)] ring-1 ring-white/15">
              <PlatformIcon platform="instagram" size="lg" />
            </div>
          </div>
        </div>

        {/* Layer 3: Bottom CTA over Stage Platform + Approved Footer Capsule */}
        <div className="relative z-10 flex w-full flex-col items-center pb-0.5">
          <button
            type="button"
            onClick={onContinue}
            className="relative flex w-full max-w-[324px] items-center overflow-hidden rounded-full border border-[#FFD166]/80 bg-gradient-to-b from-[#FF921F] via-[#FF6A00] to-[#DF4600] px-4 py-2.5 min-[380px]:py-3 text-white shadow-[0_0_26px_rgba(255,106,0,0.72),inset_0_1px_1px_rgba(255,255,255,0.45)] transition-transform active:scale-[0.985] cursor-pointer"
          >
            {/* Subtle continuous light shimmer sweep across button */}
            <span
              className="welcome-cta-shimmer pointer-events-none absolute inset-y-0 left-0 w-16 bg-gradient-to-r from-transparent via-white/45 to-transparent"
              aria-hidden="true"
            />
            <svg
              viewBox="0 0 28 22"
              className="relative z-10 h-5 w-6 shrink-0 text-white"
              fill="none"
              aria-hidden="true"
            >
              <rect
                x="1.5"
                y="3.5"
                width="17"
                height="15"
                rx="3.5"
                stroke="currentColor"
                strokeWidth="2"
              />
              <path
                d="M18.5 8.5L25.5 4.8a1 1 0 0 1 1.5.88v10.64a1 1 0 0 1-1.5.88L18.5 13.5V8.5Z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path d="M8.5 8.2v5.6L13.2 11 8.5 8.2Z" fill="currentColor" />
            </svg>
            <span className="relative z-10 mx-2.5 h-5 w-px shrink-0 bg-white/45" aria-hidden="true" />
            <span className="relative z-10 flex-1 text-center font-display text-[15.5px] min-[380px]:text-[17px] font-bold tracking-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.45)]">
              Enter Creator Studio
            </span>
            <ChevronRight className="relative z-10 h-5 w-5 shrink-0 stroke-[2.75] text-white" aria-hidden="true" />
          </button>

          {/* Leave room for the illuminated stage platform rim beneath CTA */}
          <div className="h-6 min-[380px]:h-8" aria-hidden="true" />

          <footer className="w-full max-w-[356px] rounded-[16px] border border-[#FF7A18]/85 bg-[#040B1F]/88 px-2.5 py-2 shadow-[0_0_20px_rgba(255,106,0,0.22),inset_0_0_12px_rgba(14,116,214,0.18)] backdrop-blur-md">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <Rocket className="h-[18px] w-[18px] min-[380px]:h-5 min-[380px]:w-5 shrink-0 text-[#FF7A18]" aria-hidden="true" />
                <div className="leading-tight">
                  <span className="block text-[9.5px] font-medium text-slate-200">Created by</span>
                  <span className="block font-display text-[11px] min-[380px]:text-[12px] font-extrabold italic tracking-tight text-[#FF7A18]">
                    JEENEX.TECH
                  </span>
                </div>
              </div>

              <span className="h-7 w-px shrink-0 bg-white/25" aria-hidden="true" />

              <div className="flex items-center gap-1.5 min-w-0">
                <Settings className="h-[18px] w-[18px] min-[380px]:h-5 min-[380px]:w-5 shrink-0 text-[#FF7A18]" aria-hidden="true" />
                <div className="leading-tight">
                  <span className="block text-[9.5px] font-medium text-slate-200">Developed by</span>
                  <span className="block whitespace-nowrap font-display text-[9.5px] min-[380px]:text-[10.5px] font-bold tracking-tight text-white">
                    JITENDRA GOVIND GOAR
                  </span>
                </div>
              </div>
            </div>
          </footer>
        </div>
      </div>

      {/* DESKTOP WELCOME SCREEN (>= 768px) — PRESERVED UNCHANGED */}
      <div className="hidden md:flex relative min-h-screen flex-col items-center justify-between overflow-hidden studio-canvas px-6 py-10 text-white">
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
    </>
  );
}
