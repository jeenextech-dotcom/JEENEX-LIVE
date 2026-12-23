import React, {useEffect, useState} from 'react';
import {Film} from 'lucide-react';
import {getDeviceMediaRecord} from '../services/deviceMediaStorage';

interface DeviceThumbnailImgProps {
  mediaId?: string | null;
  userId?: string;
  fallbackUrl?: string | null;
  videoMediaId?: string | null;
  videoFallbackUrl?: string | null;
  alt: string;
  className?: string;
  fallbackIconClassName?: string;
}

function appendFirstFrameFragment(url: string): string {
  if (!url) return '';
  if (url.includes('#')) return url;
  return `${url}#t=0.1`;
}

export const DeviceThumbnailImg: React.FC<DeviceThumbnailImgProps> = ({
  mediaId,
  userId,
  fallbackUrl,
  videoMediaId,
  videoFallbackUrl,
  alt,
  className = 'w-full h-full object-cover',
  fallbackIconClassName = 'w-5 h-5 text-slate-400',
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [videoObjectUrl, setVideoObjectUrl] = useState<string | null>(null);
  const [videoError, setVideoError] = useState(false);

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

  const imageSrc = objectUrl || fallbackUrl || '';
  const shouldLoadVideoFallback = (!imageSrc || imageError) && Boolean(videoMediaId);

  useEffect(() => {
    let active = true;
    let createdVideoUrl: string | null = null;
    setVideoError(false);

    if (!shouldLoadVideoFallback || !videoMediaId) {
      setVideoObjectUrl(null);
      return () => {
        active = false;
      };
    }

    void getDeviceMediaRecord(videoMediaId, userId).then((record) => {
      if (!active) return;
      if (!record?.blob) {
        setVideoObjectUrl(null);
        return;
      }
      createdVideoUrl = URL.createObjectURL(record.blob);
      setVideoObjectUrl(createdVideoUrl);
    });

    return () => {
      active = false;
      if (createdVideoUrl) {
        URL.revokeObjectURL(createdVideoUrl);
      }
    };
  }, [shouldLoadVideoFallback, videoMediaId, userId]);

  if (imageSrc && !imageError) {
    return (
      <img
        src={imageSrc}
        alt={alt}
        className={className}
        onError={() => setImageError(true)}
      />
    );
  }

  const videoSrc = videoObjectUrl || videoFallbackUrl || '';
  if (videoSrc && !videoError) {
    return (
      <video
        src={appendFirstFrameFragment(videoSrc)}
        aria-label={alt}
        muted
        playsInline
        preload="metadata"
        className={className}
        onError={() => setVideoError(true)}
      />
    );
  }

  return (
    <div className="w-full h-full flex items-center justify-center bg-slate-800/80 text-slate-400">
      <Film className={fallbackIconClassName} />
    </div>
  );
};
