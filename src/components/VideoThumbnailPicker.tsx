import {ChangeEvent, useState} from 'react';
import {Film, HardDrive, ImagePlus, Play, Trash2, UploadCloud, X} from 'lucide-react';
import {
  deleteDeviceMediaRecord,
  saveDeviceMediaFile,
} from '../services/deviceMediaStorage';
import {
  extractImageDimensionsFromFile,
  extractVideoMetadataFromFile,
  formatDurationLabel,
  formatFileSize,
} from '../services/mediaValidationService';
import type {
  LocalThumbnailSelection,
  LocalVideoSelection,
  PublishingSourceType,
} from '../types/publishing';

interface VideoThumbnailPickerProps {
  userId?: string;
  sourceType: PublishingSourceType;
  video: LocalVideoSelection | null;
  thumbnail: LocalThumbnailSelection | null;
  missingDeviceMediaNotice?: string | null;
  compactLayout?: boolean;
  onVideoSelected: (next: LocalVideoSelection | null) => void;
  onThumbnailSelected: (next: LocalThumbnailSelection | null) => void;
  onRequestPreviewVideo?: () => void;
}

export function VideoThumbnailPicker({
  userId = 'local-creator',
  sourceType,
  video,
  thumbnail,
  missingDeviceMediaNotice = null,
  compactLayout = false,
  onVideoSelected,
  onThumbnailSelected,
  onRequestPreviewVideo,
}: VideoThumbnailPickerProps) {
  const [videoStorageNote, setVideoStorageNote] = useState<string | null>(null);
  const [thumbStorageNote, setThumbStorageNote] = useState<string | null>(null);
  const [showInlinePlayer, setShowInlinePlayer] = useState(false);

  const handleVideoChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (video?.previewObjectUrl) {
      URL.revokeObjectURL(video.previewObjectUrl);
    }
    if (video?.reference.deviceMediaId) {
      void deleteDeviceMediaRecord(video.reference.deviceMediaId, userId);
    }

    const extracted = await extractVideoMetadataFromFile(file);
    const saved = await saveDeviceMediaFile({
      userId,
      kind: 'video',
      file,
      fileName: file.name,
    });

    const nextSelection: LocalVideoSelection = {
      ...extracted,
      reference: {
        ...extracted.reference,
        storageProvider: 'local_device_reference',
        deviceMediaId: saved.mediaId,
      },
    };

    setVideoStorageNote(
      saved.storedInIndexedDb
        ? 'Saved locally on your device — ready for direct multi-platform publishing.'
        : saved.errorMessage ??
            'Active in this tab only (browser IndexedDB storage unavailable).'
    );
    setShowInlinePlayer(false);
    onVideoSelected(nextSelection);
    e.target.value = '';
  };

  const handleThumbChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (thumbnail?.previewObjectUrl) {
      URL.revokeObjectURL(thumbnail.previewObjectUrl);
    }
    if (thumbnail?.reference.deviceMediaId) {
      void deleteDeviceMediaRecord(thumbnail.reference.deviceMediaId, userId);
    }

    const extracted = await extractImageDimensionsFromFile(file);
    const saved = await saveDeviceMediaFile({
      userId,
      kind: 'thumbnail',
      file,
      fileName: file.name,
    });

    const nextSelection: LocalThumbnailSelection = {
      ...extracted,
      reference: {
        ...extracted.reference,
        deviceMediaId: saved.mediaId,
      },
    };

    setThumbStorageNote(
      saved.storedInIndexedDb
        ? 'Thumbnail ready on this device.'
        : saved.errorMessage ?? 'Cover active in current browser tab.'
    );
    onThumbnailSelected(nextSelection);
    e.target.value = '';
  };

  const handleRemoveVideo = () => {
    if (!video) return;
    URL.revokeObjectURL(video.previewObjectUrl);
    if (video.reference.deviceMediaId) {
      void deleteDeviceMediaRecord(video.reference.deviceMediaId, userId);
    }
    setVideoStorageNote(null);
    setShowInlinePlayer(false);
    onVideoSelected(null);
  };

  const handleRemoveThumbnail = () => {
    if (!thumbnail) return;
    URL.revokeObjectURL(thumbnail.previewObjectUrl);
    if (thumbnail.reference.deviceMediaId) {
      void deleteDeviceMediaRecord(thumbnail.reference.deviceMediaId, userId);
    }
    setThumbStorageNote(null);
    onThumbnailSelected(null);
  };

  const isShort = sourceType === 'short';

  if (compactLayout) {
    return (
      <div className="space-y-2.5">
        {missingDeviceMediaNotice && !video && (
          <div
            role="status"
            className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs font-medium text-amber-200"
          >
            {missingDeviceMediaNotice}
          </div>
        )}

        {/* Selected Video or Compact Dropzone */}
        <div className="upload-studio-card rounded-2xl p-3">
          {!video ? (
            <label className="flex min-h-[86px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-cyan-400/45 bg-[#070B22]/80 px-4 py-3 text-center transition-all hover:border-[#FF6A00] hover:bg-[#FF6A00]/10">
              <UploadCloud className="mb-1 h-7 w-7 text-cyan-300" aria-hidden="true" />
              <span className="font-display text-xs font-bold text-white sm:text-sm">
                {isShort
                  ? 'Tap or Drag Vertical Clip (MP4 / MOV)'
                  : 'Tap or Drag Video (MP4, MOV, WebM)'}
              </span>
              <span className="mt-0.5 text-[11px] text-slate-400">
                Processed directly from your device
              </span>
              <input
                type="file"
                accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
                onChange={handleVideoChange}
                className="sr-only"
              />
            </label>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (onRequestPreviewVideo) {
                        onRequestPreviewVideo();
                      } else {
                        setShowInlinePlayer((prev) => !prev);
                      }
                    }}
                    aria-label="Preview selected video"
                    className="group relative h-14 w-24 shrink-0 overflow-hidden rounded-xl border border-cyan-400/40 bg-black cursor-pointer"
                  >
                    {thumbnail ? (
                      <img
                        src={thumbnail.previewObjectUrl}
                        alt="Video preview cover"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <video
                        src={video.previewObjectUrl}
                        muted
                        preload="metadata"
                        className="h-full w-full object-cover"
                      />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 transition-colors group-hover:bg-black/50">
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-[#070B22] shadow">
                        <Play className="h-3.5 w-3.5 fill-current ml-0.5" aria-hidden="true" />
                      </span>
                    </span>
                    <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-bold text-white tabular-nums">
                      {formatDurationLabel(video.reference.durationSeconds)}
                    </span>
                  </button>

                  <div className="min-w-0">
                    <p className="truncate font-display text-sm font-bold text-white">
                      {video.reference.fileName}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-300 tabular-nums">
                      <button
                        type="button"
                        onClick={() => {
                          if (onRequestPreviewVideo) {
                            onRequestPreviewVideo();
                          } else {
                            setShowInlinePlayer((prev) => !prev);
                          }
                        }}
                        aria-label="Play preview"
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-cyan-400/50 bg-[#0A1338] text-cyan-300 hover:text-white cursor-pointer shrink-0"
                      >
                        <Play className="h-2.5 w-2.5 fill-current ml-0.5" aria-hidden="true" />
                      </button>
                      <span>{formatDurationLabel(video.reference.durationSeconds)}</span>
                      <span className="text-slate-500">|</span>
                      <span>{formatFileSize(video.reference.fileSizeBytes)}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[10px] font-medium text-cyan-300/90">
                      {videoStorageNote ?? 'Ready on this device'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleRemoveVideo}
                  aria-label="Remove selected video"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-slate-200 hover:border-rose-400/50 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {showInlinePlayer && (
                <div className="overflow-hidden rounded-xl border border-cyan-400/35 bg-black">
                  <video
                    src={video.previewObjectUrl}
                    controls
                    playsInline
                    className={`w-full bg-black ${
                      isShort ? 'mx-auto max-h-[260px] object-contain' : 'aspect-video object-contain'
                    }`}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact Thumbnail / Cover Row */}
        <div className="upload-studio-card flex items-center justify-between gap-2.5 rounded-2xl px-3 py-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <ImagePlus className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
            <span className="font-display text-xs font-bold text-white sm:text-sm whitespace-nowrap">
              Thumbnail / Cover
            </span>
            {thumbnail ? (
              <div className="flex items-center gap-2 min-w-0">
                <img
                  src={thumbnail.previewObjectUrl}
                  alt="Selected custom thumbnail preview"
                  className="h-8 w-14 shrink-0 rounded-md border border-cyan-400/40 object-cover bg-[#070B22]"
                />
                <span className="hidden truncate text-[11px] text-slate-300 sm:inline">
                  {thumbnail.reference.fileName}
                </span>
              </div>
            ) : (
              <span className="truncate text-[11px] text-slate-400">
                Optional custom image
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {thumbnail && (
              <button
                type="button"
                onClick={handleRemoveThumbnail}
                aria-label="Remove thumbnail"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-300 hover:border-rose-400/40 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
            <label className="upload-studio-cyan-btn inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
              <ImagePlus className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              <span>{thumbnail ? 'Change' : 'Upload'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleThumbChange}
                className="sr-only"
              />
            </label>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="studio-glass space-y-3 rounded-2xl p-3.5 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-1.5">
        <h3 className="font-display text-sm font-bold text-white sm:text-base">
          {isShort
            ? 'Select Vertical Clip'
            : sourceType === 'live_recording'
              ? 'Select Recorded Live Video'
              : 'Select Video File'}
        </h3>
        <span className="text-[11px] text-slate-400">
          {isShort ? 'MP4 / MOV · 9:16 vertical' : 'MP4, MOV, WebM'}
        </span>
      </div>

      {missingDeviceMediaNotice && !video && (
        <div
          role="status"
          className="rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-xs font-medium text-amber-200"
        >
          {missingDeviceMediaNotice}
        </div>
      )}

      {/* Video Picker & Preview */}
      {!video ? (
        <label className="flex min-h-[108px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-cyan-400/40 bg-[#050D22]/70 px-4 py-4 text-center transition-all hover:border-[#FF6A00] hover:bg-[#FF6A00]/10 sm:min-h-[124px]">
          <UploadCloud className="mb-1.5 h-8 w-8 text-cyan-300" aria-hidden="true" />
          <span className="font-display text-xs font-bold text-white sm:text-sm">
            {isShort
              ? 'Tap or Drag Vertical Clip (MP4 / MOV)'
              : 'Tap or Drag Video (MP4, MOV, WebM)'}
          </span>
          <span className="mt-0.5 text-[11px] text-slate-400">
            Processed directly from your device
          </span>
          <input
            type="file"
            accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
            onChange={handleVideoChange}
            className="sr-only"
          />
        </label>
      ) : (
        <div className="overflow-hidden rounded-xl border border-cyan-400/25 bg-[#040B1D]">
          <video
            src={video.previewObjectUrl}
            controls
            playsInline
            className={`w-full bg-black ${isShort ? 'mx-auto max-h-[280px] object-contain' : 'aspect-video object-contain'}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#071330]/90 px-3 py-2.5 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-300 shrink-0">
                <Film className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate font-semibold text-white">
                  {video.reference.fileName}
                </p>
                <p className="text-[11px] text-slate-300 tabular-nums">
                  {formatFileSize(video.reference.fileSizeBytes)} ·{' '}
                  {formatDurationLabel(video.reference.durationSeconds)}
                  {video.reference.width && video.reference.height
                    ? ` · ${video.reference.width}x${video.reference.height}`
                    : ''}
                  {video.reference.aspectRatio ? ` (${video.reference.aspectRatio})` : ''}
                </p>
                <p className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300">
                  <HardDrive className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {videoStorageNote ?? 'Ready on this device'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleRemoveVideo}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove
            </button>
          </div>
        </div>
      )}

      {/* Compact Custom Thumbnail / Cover Row */}
      <div className="rounded-xl bg-[#040B1D]/70 px-3 py-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <p className="text-xs font-bold text-white">Thumbnail / Cover</p>
            <p className="truncate text-[11px] text-slate-400">
              Optional custom cover image
            </p>
          </div>
          <label className="btn-studio-blue inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {thumbnail ? 'Change' : 'Upload Cover'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleThumbChange}
              className="sr-only"
            />
          </label>
        </div>

        {thumbnail && (
          <div className="mt-2 flex items-center justify-between gap-2.5 rounded-lg bg-[#071330]/90 p-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={thumbnail.previewObjectUrl}
                alt="Selected custom thumbnail preview"
                className="h-11 w-20 rounded-md object-cover bg-[#040B1D] shrink-0"
              />
              <div className="min-w-0 text-xs">
                <p className="truncate font-semibold text-white">
                  {thumbnail.reference.fileName}
                </p>
                <p className="text-[11px] text-slate-400 tabular-nums">
                  {thumbnail.reference.width && thumbnail.reference.height
                    ? `${thumbnail.reference.width}x${thumbnail.reference.height}px`
                    : thumbnail.reference.mimeType}
                  {thumbStorageNote ? ` · ${thumbStorageNote}` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRemoveThumbnail}
              aria-label="Remove thumbnail"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/15 hover:text-rose-200 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
