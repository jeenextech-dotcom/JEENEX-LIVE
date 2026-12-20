import {useId} from 'react';
import {PlatformId} from '../types/app';

interface JeenexLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export function JeenexLogo({size = 'md', showTagline = false}: JeenexLogoProps) {
  if (size === 'sm') {
    return (
      <div className="inline-flex items-center gap-2 whitespace-nowrap shrink-0">
        <span className="relative flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-[10px] bg-white p-0.5 ring-2 ring-[#FF6A00]/65 shadow-[0_0_16px_rgba(255,106,0,0.42)]">
          <img
            src="/jeenex-logo.png"
            alt="JEENEX LIVE Logo"
            className="h-full w-full rounded-[8px] object-contain"
          />
        </span>
        <span className="inline-flex items-center gap-1 font-display text-[15px] font-extrabold tracking-tight text-white">
          <span>JEENEX</span>
          <span className="text-[#FF6A00]">LIVE</span>
          <svg
            viewBox="0 0 24 24"
            className="h-3.5 w-3.5 text-[#FF2E2E] drop-shadow-[0_0_8px_rgba(255,46,46,0.65)]"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M5.5 4.2A1.8 1.8 0 0 1 8.2 2.65l12.3 7.75a1.8 1.8 0 0 1 0 3.05L8.2 21.2a1.8 1.8 0 0 1-2.7-1.53V4.2Z" />
          </svg>
        </span>
      </div>
    );
  }

  const dimClass = size === 'lg' ? 'h-40 w-40 sm:h-48 sm:w-48' : 'h-28 w-28 sm:h-32 sm:w-32';

  return (
    <div className="flex flex-col items-center text-center">
      <div
        className={`relative overflow-hidden rounded-3xl border border-[#FF8533]/45 bg-[#06112C]/90 p-2 shadow-[0_20px_50px_rgba(0,0,0,0.65),0_0_32px_rgba(255,106,0,0.22)] ${dimClass}`}
      >
        <img
          src="/jeenex-logo.png"
          alt="JEENEX LIVE — One App. Live Everywhere."
          className="h-full w-full object-contain rounded-2xl"
        />
      </div>
      {showTagline && (
        <p className="mt-3 font-display text-base font-semibold tracking-tight text-white sm:text-lg">
          One App. <span className="text-[#FF6A00]">Live Everywhere.</span>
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
  const uniqueId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const dim =
    size === 'sm'
      ? 'h-6 w-6 rounded-md'
      : size === 'lg'
        ? 'h-12 w-12 rounded-2xl'
        : 'h-9 w-9 rounded-xl';

  if (platform === 'youtube') {
    const iconBox =
      size === 'sm'
        ? 'h-6 w-7 rounded-[6px]'
        : size === 'lg'
          ? 'h-11 w-14 rounded-2xl'
          : 'h-8 w-10 rounded-xl';
    return (
      <span
        className={`inline-flex ${iconBox} items-center justify-center bg-[#FF0000] text-white shrink-0 shadow-[0_4px_14px_rgba(255,0,0,0.42)]`}
        aria-label="YouTube"
      >
        <svg viewBox="0 0 24 24" className="h-[58%] w-[58%]" fill="currentColor" aria-hidden="true">
          <path d="M8.2 6.8v10.4L17.4 12 8.2 6.8Z" />
        </svg>
      </span>
    );
  }

  if (platform === 'facebook') {
    const radius = size === 'sm' ? 'rounded-full' : size === 'lg' ? 'rounded-2xl' : 'rounded-full';
    return (
      <span
        className={`inline-flex ${dim} ${radius} items-end justify-center overflow-hidden bg-[#1877F2] text-white shrink-0 shadow-[0_4px_14px_rgba(24,119,242,0.45)]`}
        aria-label="Facebook"
      >
        <svg viewBox="0 0 24 24" className="h-[88%] w-[88%]" fill="currentColor" aria-hidden="true">
          <path d="M13.6 24v-9.4h3.15l.48-3.67H13.6V8.58c0-1.06.3-1.78 1.82-1.78h1.94V3.52c-.34-.05-1.48-.14-2.82-.14-2.8 0-4.7 1.7-4.7 4.83v2.72H6.68v3.67h3.16V24h3.76Z" />
        </svg>
      </span>
    );
  }

  const igGradId = `ig-grad-${size}-${uniqueId}`;
  return (
    <span
      className={`inline-flex ${dim} items-center justify-center overflow-hidden shrink-0 shadow-[0_4px_14px_rgba(225,48,108,0.42)]`}
      aria-label="Instagram"
    >
      <svg viewBox="0 0 24 24" className="h-full w-full" aria-hidden="true">
        <defs>
          <radialGradient id={igGradId} cx="30%" cy="107%" r="150%">
            <stop offset="0%" stopColor="#fdf497" />
            <stop offset="5%" stopColor="#fdf497" />
            <stop offset="45%" stopColor="#fd5949" />
            <stop offset="60%" stopColor="#d6249f" />
            <stop offset="90%" stopColor="#285AEB" />
          </radialGradient>
        </defs>
        <rect width="24" height="24" rx="6" fill={`url(#${igGradId})`} />
        <rect
          x="5.2"
          y="5.2"
          width="13.6"
          height="13.6"
          rx="4.1"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.9"
        />
        <circle cx="12" cy="12" r="3.3" fill="none" stroke="#FFFFFF" strokeWidth="1.9" />
        <circle cx="16.1" cy="7.9" r="1.05" fill="#FFFFFF" />
      </svg>
    </span>
  );
}
