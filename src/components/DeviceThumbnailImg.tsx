import React, {useEffect, useState} from 'react';
import {Film} from 'lucide-react';
import {getDeviceMediaRecord} from '../services/deviceMediaStorage';

interface DeviceThumbnailImgProps {
  mediaId?: string | null;
  userId?: string;
  fallbackUrl?: string | null;
  alt: string;
  className?: string;
  fallbackIconClassName?: string;
}

export const DeviceThumbnailImg: React.FC<DeviceThumbnailImgProps> = ({
  mediaId,
  userId,
  fallbackUrl,
  alt,
  className = 'w-full h-full object-cover',
  fallbackIconClassName = 'w-5 h-5 text-slate-400',
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    setImageError(false);

    if (!mediaId) {
      setObjectUrl(null);
      return () => {
        active = false;
      };
    }

    void getDeviceMediaRecord(mediaId, userId).then((record) => {
      if (!active) return;
      if (!record?.blob) {
        setObjectUrl(null);
        return;
      }
      createdUrl = URL.createObjectURL(record.blob);
      setObjectUrl(createdUrl);
    });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [mediaId, userId]);

  const src = objectUrl || fallbackUrl || '';
  if (!src || imageError) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-slate-800/80 text-slate-400">
        <Film className={fallbackIconClassName} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      onError={() => setImageError(true)}
    />
  );
};
