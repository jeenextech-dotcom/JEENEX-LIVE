import {ChangeEvent} from 'react';
import {Film, ImagePlus, Link2, Trash2, UploadCloud} from 'lucide-react';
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
  sourceType: PublishingSourceType;
  video: LocalVideoSelection | null;
  thumbnail: LocalThumbnailSelection | null;
  temporaryMediaUrl: string;
  onVideoSelected: (next: LocalVideoSelection | null) => void;
  onThumbnailSelected: (next: LocalThumbnailSelection | null) => void;
  onTemporaryMediaUrlChange: (url: string) => void;
  showInstagramUrlField?: boolean;
}

export function VideoThumbnailPicker({
  sourceType,
  video,
  thumbnail,
  temporaryMediaUrl,
  onVideoSelected,
  onThumbnailSelected,
  onTemporaryMediaUrlChange,
  showInstagramUrlField = true,
}: VideoThumbnailPickerProps) {
  const handleVideoChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (video?.previewObjectUrl) {
      URL.revokeObjectURL(video.previewObjectUrl);
    }
    const extracted = await extractVideoMetadataFromFile(file);
    onVideoSelected(extracted);
    e.target.value = '';
  };

  const handleThumbChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (thumbnail?.previewObjectUrl) {
      URL.revokeObjectURL(thumbnail.previewObjectUrl);
    }
    const extracted = await extractImageDimensionsFromFile(file);
    onThumbnailSelected(extracted);
    e.target.value = '';
  };

  const isShort = sourceType === 'short';

  return (
    <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-bold text-[#0A1E4D]">
            {isShort
              ? 'Select Vertical Short / Reel Video'
              : sourceType === 'live_recording'
                ? 'Select Recorded Live Video File'
                : 'Select Video File'}
          </h3>
          <p className="text-xs text-slate-500">
            {isShort
              ? 'MP4 or MOV · Vertical 9:16 recommended · YouTube <= 180s, FB/IG Reels 3–90s'
              : 'MP4, MOV, or WebM selected directly from your device (never stored in Firestore)'}
          </p>
        </div>
      </div>

      {/* Video Picker & Preview */}
      {!video ? (
        <label className="flex min-h-[156px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#0D47A1]/35 bg-[#F4F6FA] p-6 text-center transition-colors hover:border-[#FF6A00] hover:bg-[#FF6A00]/5">
          <UploadCloud className="mb-2.5 h-9 w-9 text-[#0D47A1]" aria-hidden="true" />
          <span className="font-display text-sm font-bold text-[#0A1E4D]">
            {isShort ? 'Choose Vertical Clip (MP4 / MOV)' : 'Choose Video from Device (MP4 / MOV)'}
          </span>
          <span className="mt-1 text-xs text-slate-500">
            Previewed locally in browser · Direct platform API upload ready
          </span>
          <input
            type="file"
            accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm,.m4v"
            onChange={handleVideoChange}
            className="sr-only"
          />
        </label>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-950">
          <video
            src={video.previewObjectUrl}
            controls
            playsInline
            className={`w-full bg-black ${isShort ? 'mx-auto max-h-[360px] object-contain' : 'aspect-video object-contain'}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#0D47A1]/10 text-[#0D47A1] shrink-0">
                <Film className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate font-semibold text-[#0A1E4D]">
                  {video.reference.fileName}
                </p>
                <p className="text-slate-500 tabular-nums">
                  {formatFileSize(video.reference.fileSizeBytes)} · Duration{' '}
                  {formatDurationLabel(video.reference.durationSeconds)}
                  {video.reference.width && video.reference.height
                    ? ` · ${video.reference.width}x${video.reference.height}`
                    : ''}
                  {video.reference.aspectRatio ? ` (${video.reference.aspectRatio})` : ''}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(video.previewObjectUrl);
                onVideoSelected(null);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-[#E53935] hover:bg-[#E53935]/5 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove
            </button>
          </div>
        </div>
      )}

      {/* Custom Thumbnail / Cover Picker */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-[#0A1E4D]">Thumbnail / Cover Image</p>
            <p className="text-[11px] text-slate-500">
              Optional custom cover image for YouTube, Facebook, or Instagram Reel
            </p>
          </div>
          <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-[#0A1E4D] px-3.5 text-xs font-semibold text-white hover:bg-[#0D47A1]">
            <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
            {thumbnail ? 'Change Cover' : 'Upload Thumbnail'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleThumbChange}
              className="sr-only"
            />
          </label>
        </div>

        {thumbnail && (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <img
                src={thumbnail.previewObjectUrl}
                alt="Selected custom thumbnail preview"
                className="h-14 w-24 rounded-lg object-cover bg-slate-200 shrink-0"
              />
              <div className="min-w-0 text-xs">
                <p className="truncate font-semibold text-slate-900">
                  {thumbnail.reference.fileName}
                </p>
                <p className="text-slate-500 tabular-nums">
                  {thumbnail.reference.width && thumbnail.reference.height
                    ? `${thumbnail.reference.width}x${thumbnail.reference.height}px`
                    : thumbnail.reference.mimeType}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(thumbnail.previewObjectUrl);
                onThumbnailSelected(null);
              }}
              aria-label="Remove thumbnail"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#E53935] cursor-pointer"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Optional Temporary Public HTTPS URL for Instagram Graph API / External Media Storage */}
      {showInstagramUrlField && (
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <label
            htmlFor="temp-media-url-input"
            className="flex items-center gap-1.5 text-xs font-bold text-[#0A1E4D]"
          >
            <Link2 className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
            Temporary Public HTTPS Media URL (Required for Instagram Graph API)
          </label>
          <input
            id="temp-media-url-input"
            type="url"
            value={temporaryMediaUrl}
            onChange={(e) => onTemporaryMediaUrlChange(e.target.value)}
            placeholder="https://your-cdn-or-temp-bucket.example.com/reel.mp4"
            className="mt-1.5 h-10 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-xs text-slate-900 focus:border-[#0D47A1] focus:bg-white focus:outline-none"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            Instagram Graph API pulls Reels from a temporary HTTPS URL (not stored in Firestore). Local/private IPs are blocked automatically.
          </p>
        </div>
      )}
    </div>
  );
}
