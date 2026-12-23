import {ChangeEvent, useEffect, useState} from 'react';
import {
  CheckCircle2,
  Film,
  HardDrive,
  Image,
  ImagePlus,
  Pencil,
  Play,
  Smartphone,
  Trash2,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react';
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
  stepNumberStart?: number;
  onVideoSelected: (next: LocalVideoSelection | null) => void;
  onThumbnailSelected: (next: LocalThumbnailSelection | null) => void;
  onRequestPreviewVideo?: () => void;
  onOpenEditPlatforms?: () => void;
}

export function VideoThumbnailPicker({
  userId = 'local-creator',
  sourceType,
  video,
  thumbnail,
  missingDeviceMediaNotice = null,
  compactLayout = false,
  stepNumberStart,
  onVideoSelected,
  onThumbnailSelected,
  onRequestPreviewVideo,
  onOpenEditPlatforms,
}: VideoThumbnailPickerProps) {
  const [videoStorageNote, setVideoStorageNote] = useState<string | null>(null);
  const [thumbStorageNote, setThumbStorageNote] = useState<string | null>(null);
  const [showInlinePlayer, setShowInlinePlayer] = useState(false);
  const [videoPreviewFailed, setVideoPreviewFailed] = useState(false);

  useEffect(() => {
    setVideoPreviewFailed(false);
  }, [video?.previewObjectUrl]);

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
        ? 'Saved locally on device'
        : saved.errorMessage ?? 'Active in this tab only'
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
        ? 'Ready on device'
        : saved.errorMessage ?? 'Active in this tab'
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
    const videoStep = stepNumberStart ?? 1;
    const thumbStep = videoStep + 1;

    return (
      <div className="space-y-2.5">
        {missingDeviceMediaNotice && !video && (
          <div
            role="status"
            className="rounded-xl border border-amber-400/50 bg-amber-950/60 px-3 py-2 text-xs font-medium text-amber-100"
          >
            {missingDeviceMediaNotice}
          </div>
        )}

        {/* Step 1: Upload Video / Upload Short / Reel */}
        <section className="publish-mock-card rounded-2xl p-2.5 sm:p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="publish-mock-step-badge tabular-nums">
                {videoStep}
              </span>
              {isShort ? (
                <Smartphone className="h-4 w-4 text-white/90 shrink-0" aria-hidden="true" />
              ) : (
                <Film className="h-4 w-4 text-white/90 shrink-0" aria-hidden="true" />
              )}
              <h2 className="font-display text-sm font-bold text-white whitespace-nowrap truncate">
                {isShort ? 'Upload Short / Reel' : 'Upload Video'}
              </h2>
            </div>

            {video ? (
              <div className="flex items-center gap-1.5 shrink-0">
                <CheckCircle2
                  className="h-4 w-4 text-emerald-400 shrink-0"
                  aria-label="Video selected"
                />
                <button
                  type="button"
                  onClick={handleRemoveVideo}
                  aria-label="Remove selected video"
                  className="flex h-6.5 w-6.5 items-center justify-center rounded-full border border-white/25 bg-white/10 text-slate-200 hover:border-rose-400 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <span className="shrink-0 rounded-full border border-white/20 bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold text-slate-200">
                {isShort ? 'MP4, MOV' : 'MP4, MOV, WebM'}
              </span>
            )}
          </div>

          <div className="mt-2">
            {!video ? (
              <label className="publish-mock-dropzone flex min-h-[72px] cursor-pointer flex-col items-center justify-center rounded-xl px-3 py-2.5 text-center sm:min-h-[80px]">
                <UploadCloud
                  className="mb-1 h-6 w-6 text-[#FFA624] drop-shadow-[0_0_10px_rgba(255,140,26,0.65)]"
                  aria-hidden="true"
                />
                <span className="font-display text-xs font-bold text-white sm:text-sm">
                  {isShort ? 'Tap to Select Short / Reel (9:16)' : 'Tap to Select Video'}
                </span>
                <input
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
                  onChange={handleVideoChange}
                  className="sr-only"
                />
              </label>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2.5 rounded-xl border border-white/15 bg-[#060E23]/90 p-2">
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
                    className={`group relative shrink-0 overflow-hidden rounded-lg bg-[#050B1C] cursor-pointer border border-white/15 ${
                      isShort ? 'h-14 w-11' : 'h-13 w-24'
                    }`}
                  >
                    {!videoPreviewFailed ? (
                      <video
                        key={video.previewObjectUrl}
                        src={
                          video.previewObjectUrl.includes('#')
                            ? video.previewObjectUrl
                            : `${video.previewObjectUrl}#t=0.1`
                        }
                        muted
                        playsInline
                        preload="metadata"
                        onLoadedMetadata={(e) => {
                          const el = e.currentTarget;
                          if (el.readyState >= 1 && el.currentTime === 0) {
                            try {
                              el.currentTime = Math.min(0.1, (el.duration || 1) / 2);
                            } catch {
                              // Ignore seek errors on streaming/restricted codecs
                            }
                          }
                        }}
                        onError={() => setVideoPreviewFailed(true)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-slate-300">
                        {isShort ? (
                          <Smartphone className="h-5 w-5 text-[#FFA624]" aria-hidden="true" />
                        ) : (
                          <Film className="h-5 w-5 text-[#FFA624]" aria-hidden="true" />
                        )}
                      </span>
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 group-hover:bg-black/50">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/40">
                        <Play className="h-3 w-3 fill-current ml-0.5" aria-hidden="true" />
                      </span>
                    </span>
                    <span className="absolute bottom-0.5 right-0.5 rounded bg-black/85 px-1 py-0.5 text-[9px] font-bold text-white tabular-nums">
                      {formatDurationLabel(video.reference.durationSeconds)}
                    </span>
                  </button>

                  <div className="min-w-0 flex-1">
                    <p className="truncate font-display text-xs font-bold text-white sm:text-sm">
                      {video.reference.fileName}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-300 tabular-nums">
                      {formatDurationLabel(video.reference.durationSeconds)} ·{' '}
                      {formatFileSize(video.reference.fileSizeBytes)}
                      {video.reference.aspectRatio ? ` · ${video.reference.aspectRatio}` : ''}
                    </p>
                    <p className="mt-0.5 truncate text-[10px] font-semibold text-emerald-400">
                      {videoStorageNote ?? 'Ready on this device'}
                    </p>
                  </div>

                  <label className="publish-mock-edit-btn inline-flex h-7.5 shrink-0 cursor-pointer items-center rounded-full px-3 text-[11px] font-bold">
                    Replace
                    <input
                      type="file"
                      accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
                      onChange={handleVideoChange}
                      className="sr-only"
                    />
                  </label>
                </div>

                {showInlinePlayer && (
                  <div className="overflow-hidden rounded-xl border border-white/15 bg-black">
                    <video
                      src={video.previewObjectUrl}
                      controls
                      playsInline
                      className={`w-full bg-black ${
                        isShort ? 'mx-auto max-h-[240px] object-contain' : 'aspect-video object-contain'
                      }`}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Step 2: Thumbnail / Cover */}
        <section className="publish-mock-card rounded-2xl p-2.5 sm:p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="publish-mock-step-badge tabular-nums">
                {thumbStep}
              </span>
              <Image className="h-4 w-4 text-[#FFA624] shrink-0" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold text-white whitespace-nowrap">
                Thumbnail / Cover
              </h2>
            </div>

            {thumbnail && (
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="hidden max-w-[140px] truncate text-[10px] text-emerald-300 sm:inline">
                  {thumbnail.reference.fileName}
                  {thumbStorageNote ? ` · ${thumbStorageNote}` : ''}
                </span>
                <CheckCircle2
                  className="h-4 w-4 text-emerald-400 shrink-0"
                  aria-label="Thumbnail selected"
                />
                <button
                  type="button"
                  onClick={handleRemoveThumbnail}
                  aria-label="Remove thumbnail"
                  className="flex h-6 w-6 items-center justify-center rounded-full border border-white/20 bg-white/10 text-slate-200 hover:border-rose-400 hover:bg-rose-500/20 hover:text-rose-200 cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          <div className="mt-2 flex items-center justify-between gap-2.5">
            <div
              aria-label={thumbnail ? 'Selected thumbnail cover preview' : 'No custom thumbnail selected'}
              className={`relative shrink-0 overflow-hidden rounded-lg border border-white/25 bg-[#081229] shadow-[0_4px_14px_rgba(0,0,0,0.45)] ${
                isShort ? 'h-14 w-11 sm:h-15 sm:w-12' : 'h-12 w-24 sm:h-13 sm:w-28'
              }`}
            >
              {thumbnail ? (
                <img
                  src={thumbnail.previewObjectUrl}
                  alt="Selected custom thumbnail preview"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-slate-400">
                  <Image className="h-4 w-4 text-slate-400" aria-hidden="true" />
                  <span className="text-[9px] font-semibold leading-none">
                    No cover
                  </span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0 ml-auto">
              <label className="publish-mock-upload-btn inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-bold whitespace-nowrap sm:h-9 sm:px-4">
                <Upload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{thumbnail ? 'Change' : 'Upload'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleThumbChange}
                  className="sr-only"
                />
              </label>

              {onOpenEditPlatforms && (
                <button
                  type="button"
                  onClick={onOpenEditPlatforms}
                  className="publish-mock-edit-btn inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-bold whitespace-nowrap sm:h-9 sm:px-4"
                >
                  <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Edit</span>
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="studio-glass space-y-3 rounded-2xl p-3.5 sm:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-1.5">
        <h3 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">
          {isShort
            ? 'Select Vertical Clip'
            : sourceType === 'live_recording'
              ? 'Select Recorded Live Video'
              : 'Select Video File'}
        </h3>
        <span className="text-[11px] text-slate-500">
          {isShort ? 'MP4 / MOV · 9:16 vertical' : 'MP4, MOV, WebM'}
        </span>
      </div>

      {missingDeviceMediaNotice && !video && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
        >
          {missingDeviceMediaNotice}
        </div>
      )}

      {!video ? (
        <label className="flex min-h-[108px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-[#F8FAFC] px-4 py-4 text-center transition-colors hover:border-[#FF6A00] hover:bg-[#FFF7ED] sm:min-h-[124px]">
          <UploadCloud className="mb-1.5 h-8 w-8 text-[#FF6A00]" aria-hidden="true" />
          <span className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
            {isShort
              ? 'Tap or Drag Vertical Clip (MP4 / MOV)'
              : 'Tap or Drag Video (MP4, MOV, WebM)'}
          </span>
          <span className="mt-0.5 text-[11px] text-slate-500">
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
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <video
            src={video.previewObjectUrl}
            controls
            playsInline
            className={`w-full bg-black ${isShort ? 'mx-auto max-h-[280px] object-contain' : 'aspect-video object-contain'}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#F8FAFC] px-3 py-2.5 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FFF3E8] text-[#FF6A00] shrink-0">
                <Film className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate font-semibold text-[#0A162E]">
                  {video.reference.fileName}
                </p>
                <p className="text-[11px] text-slate-600 tabular-nums">
                  {formatFileSize(video.reference.fileSizeBytes)} ·{' '}
                  {formatDurationLabel(video.reference.durationSeconds)}
                  {video.reference.width && video.reference.height
                    ? ` · ${video.reference.width}x${video.reference.height}`
                    : ''}
                  {video.reference.aspectRatio ? ` (${video.reference.aspectRatio})` : ''}
                </p>
                <p className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                  <HardDrive className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {videoStorageNote ?? 'Ready on this device'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleRemoveVideo}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <p className="text-xs font-bold text-[#0A162E]">Thumbnail / Cover</p>
            <p className="truncate text-[11px] text-slate-500">
              Optional custom cover image
            </p>
          </div>
          <label className="btn-studio-navy inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold">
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
          <div className="mt-2 flex items-center justify-between gap-2.5 rounded-lg border border-slate-200 bg-white p-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <img
                src={thumbnail.previewObjectUrl}
                alt="Selected custom thumbnail preview"
                className="h-11 w-20 rounded-md object-cover bg-slate-100 shrink-0"
              />
              <div className="min-w-0 text-xs">
                <p className="truncate font-semibold text-[#0A162E]">
                  {thumbnail.reference.fileName}
                </p>
                <p className="text-[11px] text-slate-500 tabular-nums">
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
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-700 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
