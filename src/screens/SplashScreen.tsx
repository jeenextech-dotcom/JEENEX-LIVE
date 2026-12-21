interface SplashScreenProps {
  onContinue: () => void;
}

const APPROVED_SPLASH_IMAGE =
  '/assets/aistudio/a_detailed_3d_neon_glossy_promotional_app_splash_p_7791609c.png';

export function SplashScreen({onContinue}: SplashScreenProps) {
  return (
    <div className="relative flex h-[100dvh] w-full items-center justify-center overflow-hidden bg-[#020612] select-none">
      {/* Exact approved 9:16 reference image container — zero cropping, zero color or layout alteration */}
      <div
        className="relative aspect-[9/16] max-h-full max-w-full overflow-hidden md:rounded-[24px] md:shadow-[0_30px_90px_rgba(0,0,0,0.85)]"
        style={{
          width: 'min(100%, calc(100dvh * 9 / 16))',
          height: 'min(100dvh, calc(100vw * 16 / 9))',
        }}
      >
        <img
          src={APPROVED_SPLASH_IMAGE}
          alt="JEENEX LIVE — One App. Live Everywhere."
          referrerPolicy="no-referrer"
          draggable={false}
          decoding="sync"
          fetchPriority="high"
          className="block h-full w-full object-contain select-none"
        />

        {/* Semantic screen-reader metadata matching the exact artwork */}
        <div className="sr-only">
          <h1>JEENEX LIVE</h1>
          <p>One App. Live Everywhere.</p>
          <span aria-label="YouTube">YouTube</span>
          <span aria-label="Facebook">Facebook</span>
          <span aria-label="Instagram">Instagram</span>
          <span>Created by JEENEX.TECH</span>
          <span>Developed by JITENDRA GOVIND GOAR</span>
        </div>

        {/* Pixel-aligned interactive hit target positioned directly over the painted Enter Creator Studio button */}
        <button
          type="button"
          onClick={onContinue}
          aria-label="Enter Creator Studio"
          className="absolute left-[5%] right-[5%] top-[78.2%] h-[8.8%] cursor-pointer rounded-full bg-transparent transition-colors duration-150 active:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFD166] focus-visible:ring-offset-2 focus-visible:ring-offset-[#020612]"
        >
          <span className="sr-only">Enter Creator Studio</span>
        </button>
      </div>
    </div>
  );
}
