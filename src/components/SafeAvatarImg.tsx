import {ReactNode, useEffect, useState} from 'react';

interface SafeAvatarImgProps {
  src?: string | null;
  alt: string;
  className: string;
  fallback: ReactNode;
}

export function SafeAvatarImg({
  src,
  alt,
  className,
  fallback,
}: SafeAvatarImgProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
