import {ReactNode, useEffect, useState} from 'react';

interface SafeAvatarImgProps {
  src?: string | null;
  alt: string;
  className: string;
  fallback: ReactNode;
}

const KNOWN_HTTPS_AVATAR_HOSTS = [
  'graph.facebook.com',
  'fbcdn.net',
  'fbsbx.com',
  'googleusercontent.com',
  'ggpht.com',
];

function isKnownHttpsAvatarHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return KNOWN_HTTPS_AVATAR_HOSTS.some(
    (allowed) => lower === allowed || lower.endsWith(`.${allowed}`)
  );
}

export function normalizeSafeAvatarUrl(src?: string | null): string | null {
  if (typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('data:image/') || trimmed.startsWith('blob:')) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol === 'https:') {
    return parsed.toString();
  }
  if (parsed.protocol === 'http:' && isKnownHttpsAvatarHost(parsed.hostname)) {
    parsed.protocol = 'https:';
    return parsed.toString();
  }

  return null;
}

export function SafeAvatarImg({
  src,
  alt,
  className,
  fallback,
}: SafeAvatarImgProps) {
  const normalizedSrc = normalizeSafeAvatarUrl(src);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setLoadedSrc(null);
    setFailedSrc(null);
  }, [normalizedSrc]);

  if (!normalizedSrc || failedSrc === normalizedSrc) {
    return <>{fallback}</>;
  }

  if (loadedSrc === normalizedSrc) {
    return (
      <img
        src={normalizedSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(normalizedSrc)}
        className={className}
      />
    );
  }

  return (
    <>
      {fallback}
      <img
        src={normalizedSrc}
        alt=""
        aria-hidden="true"
        loading="eager"
        referrerPolicy="no-referrer"
        onLoad={() => setLoadedSrc(normalizedSrc)}
        onError={() => setFailedSrc(normalizedSrc)}
        className="hidden"
      />
    </>
  );
}
