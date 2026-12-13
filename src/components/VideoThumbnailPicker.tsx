import {ChangeEvent, useState} from 'react';
import {Film, HardDrive, ImagePlus, Link2, Trash2, UploadCloud} from 'lucide-react';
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
  temporaryMediaUrl: string;
  missingDeviceMediaNotice?: string | null;
  onVideoSelected: (next: LocalVideoSelection | null) => void;
  onThumbnailSelected: (next: LocalThumbnailSelection | null) => void;
  onTemporaryMediaUrlChange: (url: string) => void;
  showInstagramUrlField?: boolean;
}

export function VideoThumbnailPicker({
  userId = 'local-creator',
  sourceType,
  video,
  thumbnail,
  temporaryMediaUrl,
  missingDeviceMediaNotice = null,
  onVideoSelected,
  onThumbnailSelected,
  onTemporaryMediaUrlChange,
  showInstagramUrlField = true,
}: VideoThumbnailPickerProps) {
  const [videoStorageNote, setVideoStorageNote] = useState<string | null>(null);
  const [thumbStorageNote, setThumbStorageNote] = useState<string | null>(null);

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
        ? 'Saved in your device browser storage (IndexedDB) — not stored on JEENEX LIVE servers.'
        : saved.errorMessage ??
            'Active in this tab only (browser IndexedDB storage unavailable or full).'
    );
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
        ? 'Cover stored in browser IndexedDB on this device.'
        : saved.errorMessage ?? 'Cover active in current browser tab.'
    );
    onThumbnailSelected(nextSelection);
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
              ? 'MP4 or MOV · Vertical 9:16 recommended · Stored locally in device IndexedDB'
              : 'MP4, MOV, or WebM stored in your browser IndexedDB (never stored on JEENEX LIVE servers)'}
          </p>
        </div>
      </div>

      {missingDeviceMediaNotice && !video && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900"
        >
          {missingDeviceMediaNotice}
        </div>
      )}

      {/* Video Picker & Preview */}
      {!video ? (
        <label className="flex min-h-[156px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed border-[#0D47A1]/35 bg-[#F4F6FA] p-6 text-center transition-colors hover:border-[#FF6A00] hover:bg-[#FF6A00]/5">
          <UploadCloud className="mb-2.5 h-9 w-9 text-[#0D47A1]" aria-hidden="true" />
          <span className="font-display text-sm font-bold text-[#0A1E4D]">
            {isShort ? 'Choose Vertical Clip (MP4 / MOV)' : 'Choose Video from Device (MP4 / MOV)'}
          </span>
          <span className="mt-1 text-xs text-slate-500">
            Saved in browser storage (IndexedDB) on your device · Zero server storage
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
                <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#0D47A1]">
                  <HardDrive className="h-3 w-3 shrink-0" aria-hidden="true" />
                  {videoStorageNote ??
                    (video.reference.deviceMediaId
                      ? 'Stored in device browser storage (IndexedDB)'
                      : 'Selected from your device')}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(video.previewObjectUrl);
                if (video.reference.deviceMediaId) {
                  void deleteDeviceMediaRecord(video.reference.deviceMediaId, userId);
                }
                setVideoStorageNote(null);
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
              Stored in browser IndexedDB on your device for YouTube, Facebook, or Instagram drafts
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
                {thumbStorageNote && (
                  <p className="text-[11px] font-medium text-[#0D47A1]">{thumbStorageNote}</p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(thumbnail.previewObjectUrl);
                if (thumbnail.reference.deviceMediaId) {
                  void deleteDeviceMediaRecord(thumbnail.reference.deviceMediaId, userId);
                }
                setThumbStorageNote(null);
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

      {/* Required Public HTTPS URL for Instagram Graph API / External Media Storage */}
      {showInstagramUrlField && (
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <label
            htmlFor="temp-media-url-input"
            className="flex items-center gap-1.5 text-xs font-bold text-[#0A1E4D]"
          >
            <Link2 className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
            Public HTTPS Media URL (Required for Automatic Instagram Graph API Publishing)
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
            Instagram Graph API requires a publicly accessible HTTPS video URL and cannot read files stored only in browser IndexedDB. Use an external HTTPS URL for auto-publishing or Scheduled Reminder mode for manual posting.
          </p>
        </div>
      )}
    </div>
  );
}
