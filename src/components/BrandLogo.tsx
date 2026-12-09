import {PlatformId} from '../types/app';

interface JeenexLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export function JeenexLogo({size = 'md', showTagline = false}: JeenexLogoProps) {
  if (size === 'sm') {
    return (
      <div className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
        <img
          src="/pwa-192x192.png"
          alt="JEENEX LIVE Logo"
          className="h-8 w-8 rounded-lg object-contain shrink-0"
        />
        <span className="font-display text-base font-bold tracking-tight text-white">
          JEENEX{' '}
          <span className="inline-block rounded bg-[#E53935] px-1.5 py-0.5 text-xs font-bold tracking-wide text-white">
            LIVE
          </span>
        </span>
      </div>
    );
  }

  const dimClass = size === 'lg' ? 'h-48 w-48 sm:h-56 sm:w-56' : 'h-36 w-36';

  return (
    <div className="flex flex-col items-center text-center">
      <div className={`overflow-hidden rounded-3xl shadow-2xl ${dimClass}`}>
        <img
          src="/jeenex-logo.png"
          alt="JEENEX LIVE — One App. Live Everywhere."
          className="h-full w-full object-contain"
        />
      </div>
      {showTagline && (
        <p className="mt-3 font-display text-base font-medium text-white/95">
          One App. <span className="font-semibold text-[#FF6A00]">Live Everywhere.</span>
        </p>
      )}
    </div>
  );
}

interface PlatformIconProps {
  platform: PlatformId;
  size?: 'sm' | 'md' | 'lg';
}

export function PlatformIcon({platform, size = 'md'}: PlatformIconProps) {
  const dim =
    size === 'sm' ? 'h-6 w-6' : size === 'lg' ? 'h-12 w-12' : 'h-9 w-9';

  if (platform === 'youtube') {
    return (
      <span
        className={`inline-flex ${dim} items-center justify-center rounded-xl bg-[#E53935] text-white shrink-0`}
        aria-label="YouTube"
      >
        <svg viewBox="0 0 24 24" className="h-[55%] w-[55%]" fill="currentColor" aria-hidden="true">
          <path d="M21.58 7.19a2.75 2.75 0 0 0-1.94-1.95C17.93 4.78 12 4.78 12 4.78s-5.93 0-7.64.46A2.75 2.75 0 0 0 2.42 7.19 28.7 28.7 0 0 0 2 12a28.7 28.7 0 0 0 .42 4.81 2.75 2.75 0 0 0 1.94 1.95c1.71.46 7.64.46 7.64.46s5.93 0 7.64-.46a2.75 2.75 0 0 0 1.94-1.95A28.7 28.7 0 0 0 22 12a28.7 28.7 0 0 0-.42-4.81ZM10 15.1V8.9L15.4 12 10 15.1Z" />
        </svg>
      </span>
    );
  }

  if (platform === 'facebook') {
    return (
      <span
        className={`inline-flex ${dim} items-center justify-center rounded-xl bg-[#0D47A1] text-white shrink-0`}
        aria-label="Facebook"
      >
        <svg viewBox="0 0 24 24" className="h-[58%] w-[58%]" fill="currentColor" aria-hidden="true">
          <path d="M13.5 21v-8h2.7l.4-3h-3.1V8.1c0-.9.3-1.5 1.6-1.5h1.6V3.9c-.3 0-1.3-.1-2.4-.1-2.4 0-4 1.4-4 4.1V10H7.6v3h2.7v8h3.2Z" />
        </svg>
      </span>
    );
  }

  return (
    <span
      className={`inline-flex ${dim} items-center justify-center rounded-xl bg-gradient-to-tr from-[#FF6A00] via-[#E53935] to-[#7C3AED] text-white shrink-0`}
      aria-label="Instagram"
    >
      <svg viewBox="0 0 24 24" className="h-[56%] w-[56%]" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
