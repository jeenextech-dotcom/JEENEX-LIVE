import {useState} from 'react';
import {
  AlertCircle,
  AlignLeft,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Clock,
  Copy,
  FileText,
  Hash,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Play,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  UploadCloud,
  X,
} from 'lucide-react';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {
  formatDurationLabel,
  formatFileSize,
  validatePublishingClient,
  validateTemporaryMediaUrlClient,
} from '../services/mediaValidationService';
import {
  validateInstagramScheduleMediaUrlViaBackend,
  type ValidateMediaUrlResult,
} from '../services/publishingApiService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {AppScreen, PlatformAccount, PlatformId} from '../types/app';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  LocalThumbnailSelection,
  LocalVideoSelection,
  PublishingJobRecord,
  YouTubeContentPayload,
} from '../types/publishing';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  getDefaultScheduleInputs,
  localDateTimeToUtcIso,
  SUPPORTED_TIMEZONES,
  validateScheduledPublishTime,
} from '../utils/scheduleTimezone';
import {
  DEFAULT_MANUAL_PLATFORM_EDITS,
  FACEBOOK_DESCRIPTION_API_MAX_CHARS,
  FACEBOOK_DESCRIPTION_UI_MAX_CHARS,
  FACEBOOK_TITLE_MAX_CHARS,
  INSTAGRAM_CAPTION_MAX_CHARS,
  mergePendingTags,
  YOUTUBE_DESCRIPTION_MAX_CHARS,
  YOUTUBE_TAGS_MAX_COUNT,
  YOUTUBE_TITLE_MAX_CHARS,
  type ManualPlatformEdits,
} from '../utils/uploadFormCopyAll';
import {PlatformIcon} from './BrandLogo';
import {PublishStatusCard} from './PublishStatusCard';
import {TagChipsInput} from './TagChipsInput';
import {VideoThumbnailPicker} from './VideoThumbnailPicker';

interface UploadStudioFormProps {
  modeType: 'video' | 'short';
  userId: string;
  platforms: Record<PlatformId, PlatformAccount>;
  video: LocalVideoSelection | null;
  thumbnail: LocalThumbnailSelection | null;
  missingDeviceMediaNotice: string | null;
  onVideoSelected: (next: LocalVideoSelection | null) => void;
  onThumbnailSelected: (next: LocalThumbnailSelection | null) => void;
  commonTitle: string;
  onCommonTitleChange: (next: string) => void;
  commonDescription: string;
  onCommonDescriptionChange: (next: string) => void;
  commonTags: string[];
  onCommonTagsChange: (next: string[]) => void;
  pendingTagInput: string;
  onPendingTagInputChange: (next: string) => void;
  onCopyAll: () => void;
  onResetCommon?: () => void;
  manualEdits?: ManualPlatformEdits;
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
  onYouTubeChange: (
    next: YouTubeContentPayload,
    editedField?: 'title' | 'description' | 'tags'
  ) => void;
  onFacebookChange: (
    next: FacebookContentPayload,
    editedField?: 'title' | 'caption'
  ) => void;
  onInstagramChange: (
    next: InstagramContentPayload,
    editedField?: 'caption'
  ) => void;
  scheduleEnabled: boolean;
  onScheduleEnabledChange: (enabled: boolean) => void;
  scheduleDate: string;
  scheduleTime: string;
  scheduleTimezone: string;
  onScheduleDateTimeChange: (date: string, time: string, tz: string) => void;
  scheduleTargets: Record<PlatformId, boolean>;
  onScheduleTargetChange: (platform: PlatformId, checked: boolean) => void;
  isSubmitting: boolean;
  validationError: string | null;
  onPublishAll: () => void;
  onSaveDraft: () => void;
  onNavigate: (screen: AppScreen) => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onNotify: (msg: string) => void;
  shortsFormatBar?: Array<{
    id: PlatformId;
    label: string;
    shortLabel: string;
    rule: string;
    enabled: boolean;
    hasClipSelected: boolean;
    hasFormatWarning: boolean;
    errorMessage?: string;
  }>;
  youtubeProgress: YouTubeUploadProgress | null;
  facebookProgress: FacebookUploadProgress | null;
  instagramProgress: InstagramUploadProgress | null;
  thumbnailWarnings: Partial<Record<PlatformId, string>>;
  activeJob: PublishingJobRecord | null;
  secondaryJob: PublishingJobRecord | null;
  retryingPlatform: PlatformId | null;
  retryingThumbnailPlatform?: 'youtube' | 'facebook' | null;
  onRetryPlatform: (job: PublishingJobRecord, platform: PlatformId) => void;
  onRetryThumbnailOnly?: (
    job: PublishingJobRecord,
    platform: 'youtube' | 'facebook'
  ) => void;
}

const PLATFORM_LIST: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function counterTone(count: number, max: number, warnAt?: number): string {
  if (count > max) return 'text-rose-400 font-bold';
  if (warnAt !== undefined && count > warnAt) return 'text-amber-300 font-semibold';
  if (count > 0) return 'text-emerald-300 font-semibold';
  return 'text-slate-400';
}

export function UploadStudioForm({
  modeType,
  userId,
  platforms,
  video,
  thumbnail,
  missingDeviceMediaNotice,
  onVideoSelected,
  onThumbnailSelected,
  commonTitle,
  onCommonTitleChange,
  commonDescription,
  onCommonDescriptionChange,
  commonTags,
  onCommonTagsChange,
  pendingTagInput,
  onPendingTagInputChange,
  onCopyAll,
  onResetCommon,
  manualEdits = DEFAULT_MANUAL_PLATFORM_EDITS,
  youtube,
  facebook,
  instagram,
  onYouTubeChange,
  onFacebookChange,
  onInstagramChange,
  scheduleEnabled,
  onScheduleEnabledChange,
  scheduleDate,
  scheduleTime,
  scheduleTimezone,
  onScheduleDateTimeChange,
  scheduleTargets,
  onScheduleTargetChange,
  isSubmitting,
  validationError,
  onPublishAll,
  onSaveDraft,
  onNavigate,
  onOpenConnectFlow,
  onNotify,
  shortsFormatBar = [],
  youtubeProgress,
  facebookProgress,
  instagramProgress,
  thumbnailWarnings,
  activeJob,
  secondaryJob,
  retryingPlatform,
  retryingThumbnailPlatform = null,
  onRetryPlatform,
  onRetryThumbnailOnly,
}: UploadStudioFormProps) {
  const isShort = modeType === 'short';

  const [expanded, setExpanded] = useState<Record<PlatformId, boolean>>({
    youtube: true,
    facebook: true,
    instagram: true,
  });

  const [ytPendingTag, setYtPendingTag] = useState('');
  const [previewPlatform, setPreviewPlatform] = useState<PlatformId | 'all' | null>(null);
  const [isVerifyingIgUrl, setIsVerifyingIgUrl] = useState(false);
  const [igUrlVerifyResult, setIgUrlVerifyResult] =
    useState<ValidateMediaUrlResult | null>(null);
  const [igUrlVerifyError, setIgUrlVerifyError] = useState<string | null>(null);

  const toggleExpand = (platform: PlatformId) => {
    setExpanded((prev) => ({...prev, [platform]: !prev[platform]}));
  };

  const togglePlatformEnabled = (platform: PlatformId) => {
    if (platform === 'youtube') {
      const nextEnabled = !youtube.enabled;
      onYouTubeChange({...youtube, enabled: nextEnabled});
      if (nextEnabled) onScheduleTargetChange('youtube', true);
    } else if (platform === 'facebook') {
      const nextEnabled = !facebook.enabled;
      onFacebookChange({...facebook, enabled: nextEnabled});
      if (nextEnabled) onScheduleTargetChange('facebook', true);
    } else {
      const nextEnabled = !instagram.enabled;
      onInstagramChange({...instagram, enabled: nextEnabled});
      if (nextEnabled) onScheduleTargetChange('instagram', true);
    }
  };

  const openPreview = (target: PlatformId | 'all') => {
    if (!video) {
      onNotify('Select a video file first to preview playback.');
      return;
    }
    setPreviewPlatform(target);
  };

  const computedScheduleIso = (() => {
    if (!scheduleEnabled) return null;
    try {
      return localDateTimeToUtcIso(
        scheduleDate,
        scheduleTime,
        scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
      );
    } catch {
      return null;
    }
  })();

  const activeScheduledYoutube = scheduleEnabled && youtube.enabled && scheduleTargets.youtube;
  const activeScheduledFacebook = scheduleEnabled && facebook.enabled && scheduleTargets.facebook;
  const activeScheduledInstagram =
    scheduleEnabled && instagram.enabled && scheduleTargets.instagram;

  const scheduleValidation =
    scheduleEnabled &&
    (activeScheduledYoutube || activeScheduledFacebook || activeScheduledInstagram)
      ? computedScheduleIso
        ? validateScheduledPublishTime(computedScheduleIso, {
            hasYouTube: activeScheduledYoutube,
            hasFacebook: activeScheduledFacebook,
            hasInstagram: activeScheduledInstagram,
          })
        : {
            valid: false,
            errors: ['Select a valid future date and time for scheduling.'],
            warnings: [],
            leadMinutes: null,
          }
      : null;

  const liveValidation = validatePublishingClient({
    sourceType: modeType,
    video: video?.reference ?? null,
    platforms,
    youtubeContent: {
      ...youtube,
      enabled: youtube.enabled && scheduleTargets.youtube,
      hashtags: [],
      publishAt: activeScheduledYoutube ? computedScheduleIso : null,
      scheduleTimezone: activeScheduledYoutube ? scheduleTimezone : null,
    },
    facebookContent: {
      ...facebook,
      enabled: facebook.enabled && scheduleTargets.facebook,
      hashtags: [],
      publishAt: activeScheduledFacebook ? computedScheduleIso : null,
      scheduleTimezone: activeScheduledFacebook ? scheduleTimezone : null,
    },
    instagramContent: {
      ...instagram,
      enabled: instagram.enabled && scheduleTargets.instagram,
      hashtags: [],
      publishAt: activeScheduledInstagram ? computedScheduleIso : null,
      scheduleTimezone: activeScheduledInstagram ? scheduleTimezone : null,
    },
  });

  const igScheduleMode: 'auto' | 'reminder' = instagram.scheduleFallback ?? 'auto';
  const igClientUrlCheck =
    activeScheduledInstagram &&
    igScheduleMode === 'auto' &&
    instagram.temporaryMediaUrl?.trim()
      ? validateTemporaryMediaUrlClient(instagram.temporaryMediaUrl)
      : null;

  const handleVerifyInstagramMediaUrl = async () => {
    const rawUrl = instagram.temporaryMediaUrl?.trim() ?? '';
    const clientCheck = validateTemporaryMediaUrlClient(rawUrl);
    if (!clientCheck.valid) {
      setIgUrlVerifyResult(null);
      setIgUrlVerifyError(
        clientCheck.reason ?? 'Enter a valid public HTTPS MP4/MOV video URL.'
      );
      return;
    }

    setIsVerifyingIgUrl(true);
    setIgUrlVerifyError(null);
    setIgUrlVerifyResult(null);
    try {
      const res = await validateInstagramScheduleMediaUrlViaBackend(
        rawUrl,
        computedScheduleIso ?? undefined
      );
      setIgUrlVerifyResult(res);
      if (!res.accessible) {
        setIgUrlVerifyError(
          res.reason ?? 'Video URL is not reachable or did not return an MP4/MOV stream.'
        );
      }
    } catch (error) {
      setIgUrlVerifyError(
        error instanceof Error
          ? error.message
          : 'Unable to verify HTTPS video URL with backend.'
      );
    } finally {
      setIsVerifyingIgUrl(false);
    }
  };

  const ytTitleCount = youtube.title.length;
  const ytDescCount = youtube.description.length;
  const ytTagsCount = youtube.tags.length;
  const fbTitleCount = (facebook.title ?? '').length;
  const fbDescCount = facebook.caption.length;
  const igCaptionCount = instagram.caption.length;

  const hasAnyLimitViolation =
    (youtube.enabled &&
      (ytTitleCount > YOUTUBE_TITLE_MAX_CHARS ||
        ytDescCount > YOUTUBE_DESCRIPTION_MAX_CHARS ||
        ytTagsCount > YOUTUBE_TAGS_MAX_COUNT)) ||
    (facebook.enabled &&
      (fbTitleCount > FACEBOOK_TITLE_MAX_CHARS ||
        fbDescCount > FACEBOOK_DESCRIPTION_API_MAX_CHARS)) ||
    (instagram.enabled && igCaptionCount > INSTAGRAM_CAPTION_MAX_CHARS);

  const connectedEnabledCount = liveValidation.enabledPlatforms.filter(
    (id) => platforms[id].status === 'connected'
  ).length;

  const currentStep = activeJob
    ? 4
    : liveValidation.valid && Boolean(video)
      ? 3
      : youtube.enabled || facebook.enabled || instagram.enabled
        ? 2
        : 1;

  const getPlatformDisplayTitle = (id: PlatformId): string => {
    if (id === 'youtube') return isShort ? 'YouTube (Shorts)' : 'YouTube';
    if (id === 'facebook') {
      return isShort || facebook.publishingType === 'reel'
        ? 'Facebook Page (Reel)'
        : `Facebook Page${platforms.facebook.accountHandle ? ` (${platforms.facebook.accountHandle})` : ''}`;
    }
    return isShort ? 'Instagram (Reel)' : 'Instagram';
  };

  const getPlatformEnabled = (id: PlatformId): boolean =>
    id === 'youtube'
      ? youtube.enabled
      : id === 'facebook'
        ? facebook.enabled
        : instagram.enabled;

  const getPlatformThumbPreview = (id: PlatformId) => {
    const isFbReel = id === 'facebook' && (isShort || facebook.publishingType === 'reel');
    const ratioLabel =
      id === 'instagram' || isFbReel ? '9:16' : isShort && id === 'youtube' ? '9:16' : '16:9';

    return (
      <div className="shrink-0 w-[92px] sm:w-[104px] space-y-1 text-center">
        <div
          className={`relative mx-auto overflow-hidden rounded-lg border ${
            isFbReel
              ? 'border-amber-400/40 bg-[#070B22]/90'
              : thumbnail
                ? 'border-emerald-400/50 bg-black'
                : 'border-cyan-400/30 bg-[#070B22]/90'
          } ${ratioLabel === '9:16' ? 'h-[98px] w-[62px]' : 'h-[62px] w-full'}`}
        >
          {thumbnail ? (
            <img
              src={thumbnail.previewObjectUrl}
              alt={`${id} thumbnail preview`}
              className="h-full w-full object-cover"
            />
          ) : video ? (
            <video
              src={video.previewObjectUrl}
              muted
              preload="metadata"
              className="h-full w-full object-cover opacity-80"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-slate-500">
              <ImageIcon className="h-5 w-5" aria-hidden="true" />
            </div>
          )}
          <span className="absolute bottom-1 right-1 flex h-4 w-4 items-center justify-center rounded-full bg-black/75">
            {isFbReel ? (
              <AlertCircle className="h-3 w-3 text-amber-300" aria-hidden="true" />
            ) : thumbnail ? (
              <CheckCircle2 className="h-3 w-3 text-emerald-400" aria-hidden="true" />
            ) : (
              <ImageIcon className="h-2.5 w-2.5 text-slate-300" aria-hidden="true" />
            )}
          </span>
        </div>
        <p className="text-[10px] font-semibold text-slate-300 leading-tight">
          {isFbReel
            ? 'Reel Frame Auto'
            : `Thumbnail (${ratioLabel})`}
        </p>
      </div>
    );
  };

  const shortsWarnings = shortsFormatBar.filter(
    (item) => item.hasFormatWarning && item.errorMessage
  );

  const blockingValidationMessages = liveValidation.enabledPlatforms.flatMap((id) =>
    liveValidation.checks[id].errors.map((err) => ({platform: id, message: err}))
  );

  return (
    <div className="upload-studio-shell mx-auto w-full max-w-6xl rounded-3xl p-3 sm:p-5 space-y-4">
      {/* Studio Top Bar: Format Switcher + 4-Step Progress */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="upload-studio-card rounded-2xl p-1">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-[#070B22]/90 p-0.5">
              <button
                type="button"
                onClick={() => onNavigate('upload_video')}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 font-display text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                  !isShort
                    ? 'btn-studio-orange'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <UploadCloud
                  className={`h-3.5 w-3.5 shrink-0 ${!isShort ? 'text-white' : 'text-cyan-300'}`}
                  aria-hidden="true"
                />
                <span>Video</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('upload_shorts')}
                className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 font-display text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                  isShort
                    ? 'btn-studio-orange'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Clapperboard
                  className={`h-3.5 w-3.5 shrink-0 ${isShort ? 'text-white' : 'text-cyan-300'}`}
                  aria-hidden="true"
                />
                <span>Shorts / Reels</span>
              </button>
            </div>
          </div>

          <div>
            <h1 className="font-display text-base font-bold text-white sm:text-lg">
              {isShort ? 'Publish Shorts & Reels' : 'Publish Video'}
            </h1>
            <p className="text-xs text-slate-300">
              Write once in Common Content, review &amp; customize per platform
            </p>
          </div>
        </div>

        {/* 4-Step Studio Indicator */}
        <ol
          aria-label="Publishing steps"
          className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-300"
        >
          {[
            {step: 1, label: 'Content'},
            {step: 2, label: 'Platform Settings'},
            {step: 3, label: 'Review'},
            {step: 4, label: 'Publish'},
          ].map((item, idx) => {
            const isActive = currentStep >= item.step;
            return (
              <li key={item.step} className="flex items-center gap-2">
                {idx > 0 && (
                  <span className="hidden h-px w-4 bg-white/20 sm:inline-block" aria-hidden="true" />
                )}
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${
                      currentStep === item.step
                        ? 'bg-[#FF6A00] text-white shadow-[0_0_12px_rgba(255,106,0,0.45)]'
                        : isActive
                          ? 'bg-emerald-500/25 text-emerald-300 border border-emerald-400/50'
                          : 'bg-white/10 text-slate-400 border border-white/15'
                    }`}
                  >
                    {item.step}
                  </span>
                  <span className={isActive ? 'text-white' : 'text-slate-400'}>
                    {item.label}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      {isShort && shortsWarnings.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-200 space-y-0.5"
        >
          {shortsWarnings.map((item) => (
            <p key={item.id}>
              <strong className="font-bold">{item.label}:</strong> {item.errorMessage}
            </p>
          ))}
        </div>
      )}

      {/* Main 2-Column Studio Grid matching reference mockup */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1.08fr] lg:items-start">
        {/* LEFT COLUMN: Common Content + Media & Thumbnail + Reset / Copy All to Platforms */}
        <section className="upload-studio-card rounded-2xl p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <Layers className="h-4 w-4 shrink-0 text-[#FF8533]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold text-white sm:text-base truncate">
                Common Content{' '}
                <span className="text-xs font-normal text-slate-300">
                  (for all platforms)
                </span>
              </h2>
            </div>
          </div>

          <div className="space-y-3">
            {/* Common Title */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor={`common-title-${modeType}`}
                  className="flex items-center gap-1.5 text-xs font-bold text-slate-100"
                >
                  <FileText className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                  <span>Common Title *</span>
                </label>
                <span
                  className={`text-[11px] tabular-nums ${counterTone(
                    commonTitle.length,
                    YOUTUBE_TITLE_MAX_CHARS
                  )}`}
                >
                  {commonTitle.length} / {YOUTUBE_TITLE_MAX_CHARS}
                </span>
              </div>
              <input
                id={`common-title-${modeType}`}
                type="text"
                value={commonTitle}
                onChange={(e) => onCommonTitleChange(e.target.value)}
                placeholder="Enter common title for all platforms"
                className="upload-studio-input h-10 w-full rounded-xl px-3 text-sm"
              />
              {commonTitle.length > YOUTUBE_TITLE_MAX_CHARS && (
                <p className="mt-1 text-[11px] text-amber-200/90">
                  YouTube auto-uses the first 100 characters; Facebook accepts up to 255 characters.
                </p>
              )}
            </div>

            {/* Common Description */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor={`common-description-${modeType}`}
                  className="flex items-center gap-1.5 text-xs font-bold text-slate-100"
                >
                  <AlignLeft className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                  <span>Common Description *</span>
                </label>
                <span
                  className={`text-[11px] tabular-nums ${counterTone(
                    commonDescription.length,
                    YOUTUBE_DESCRIPTION_MAX_CHARS
                  )}`}
                >
                  {commonDescription.length} / {YOUTUBE_DESCRIPTION_MAX_CHARS}
                </span>
              </div>
              <textarea
                id={`common-description-${modeType}`}
                rows={4}
                value={commonDescription}
                onChange={(e) => onCommonDescriptionChange(e.target.value)}
                placeholder="Write description once — Copy All appends your Common Tags as #hashtags cleanly..."
                className="upload-studio-input w-full rounded-xl px-3 py-2.5 text-sm leading-relaxed"
              />
            </div>

            {/* Common Tags (auto-maps to #hashtags — NO separate Hashtags line) */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor={`common-tags-${modeType}`}
                  className="flex items-center gap-1.5 text-xs font-bold text-slate-100"
                >
                  <Hash className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                  <span>Common Tags</span>
                </label>
                <span
                  className={`text-[11px] tabular-nums ${counterTone(
                    commonTags.length,
                    YOUTUBE_TAGS_MAX_COUNT
                  )}`}
                >
                  {commonTags.length} / {YOUTUBE_TAGS_MAX_COUNT}
                </span>
              </div>
              <TagChipsInput
                id={`common-tags-${modeType}`}
                tags={commonTags}
                onChange={onCommonTagsChange}
                pendingText={pendingTagInput}
                onPendingTextChange={onPendingTagInputChange}
                placeholder="Add tags separated by comma or Enter"
                ariaLabel="Common tags"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Tags automatically convert to #hashtags in YouTube/Facebook Descriptions and Instagram Caption.
              </p>
            </div>
          </div>

          {/* Video & Thumbnail Selection Card */}
          <div className="pt-1">
            <VideoThumbnailPicker
              userId={userId}
              sourceType={isShort ? 'short' : 'video'}
              video={video}
              thumbnail={thumbnail}
              missingDeviceMediaNotice={missingDeviceMediaNotice}
              compactLayout={true}
              onVideoSelected={onVideoSelected}
              onThumbnailSelected={onThumbnailSelected}
              onRequestPreviewVideo={() => openPreview('all')}
            />
          </div>

          {/* Reset & Copy All to Platforms Buttons */}
          <div className="grid grid-cols-[120px_1fr] gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                if (onResetCommon) {
                  onResetCommon();
                } else {
                  onCommonTitleChange('');
                  onCommonDescriptionChange('');
                  onCommonTagsChange([]);
                  onPendingTagInputChange('');
                }
              }}
              className="upload-studio-cyan-btn inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              <span>Reset</span>
            </button>

            <button
              type="button"
              onClick={onCopyAll}
              className="btn-studio-orange inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-xs font-bold sm:text-sm cursor-pointer whitespace-nowrap"
            >
              <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Copy All to Platforms</span>
            </button>
          </div>
        </section>

        {/* RIGHT COLUMN: Platform Preview & Edit + Schedule */}
        <div className="space-y-4">
          <section className="upload-studio-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <Play className="h-4 w-4 text-[#FF8533] fill-current shrink-0" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-white sm:text-base truncate">
                  Platform Preview &amp; Edit
                </h2>
              </div>

              <button
                type="button"
                onClick={onCopyAll}
                className="upload-studio-cyan-btn inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Copy className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                <span>Copy All</span>
              </button>
            </div>

            <div className="space-y-3">
              {PLATFORM_LIST.map((id) => {
                const isExpanded = expanded[id];
                const isEnabled = getPlatformEnabled(id);
                const account = platforms[id];
                const isConnected = account.status === 'connected';
                const isExpired = Boolean(account.isExpired);
                const check = liveValidation.checks[id];

                const statusChip = !isEnabled
                  ? {
                      label: 'Off',
                      cls: 'bg-white/5 text-slate-400 border border-white/10',
                    }
                  : !check.valid
                    ? {
                        label: 'Check Limit',
                        cls: 'bg-rose-500/20 text-rose-200 border border-rose-400/40',
                      }
                    : isConnected
                      ? {
                          label: 'Ready',
                          cls: 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40',
                        }
                      : {
                          label: 'Needs Auth',
                          cls: 'bg-amber-500/20 text-amber-200 border border-amber-400/40',
                        };

                const isManuallyEdited =
                  (id === 'youtube' &&
                    (manualEdits.youtubeTitle ||
                      manualEdits.youtubeDescription ||
                      manualEdits.youtubeTags)) ||
                  (id === 'facebook' &&
                    (manualEdits.facebookTitle || manualEdits.facebookCaption)) ||
                  (id === 'instagram' && manualEdits.instagramCaption);

                return (
                  <div
                    key={id}
                    className={`rounded-xl transition-colors ${
                      isExpanded ? 'upload-studio-row-expanded' : 'upload-studio-row'
                    } ${!isEnabled ? 'opacity-70' : ''}`}
                  >
                    {/* Platform Card Header */}
                    <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isEnabled}
                          aria-label={`Toggle ${getPlatformDisplayTitle(id)}`}
                          onClick={() => togglePlatformEnabled(id)}
                          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                            isEnabled ? 'bg-[#FF6A00]' : 'bg-slate-700'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                              isEnabled ? 'translate-x-6' : 'translate-x-1'
                            }`}
                          />
                        </button>

                        <PlatformIcon platform={id} size="sm" />

                        <button
                          type="button"
                          onClick={() => toggleExpand(id)}
                          className="min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="truncate font-display text-xs font-bold text-white sm:text-sm">
                              {getPlatformDisplayTitle(id)}
                            </p>
                            {isManuallyEdited && (
                              <span className="text-[10px] font-semibold text-cyan-300">
                                · Edited
                              </span>
                            )}
                          </div>
                          <p className="truncate text-[10px] text-slate-400">
                            {isConnected
                              ? account.accountHandle || 'Connected'
                              : isExpired
                                ? 'Token expired'
                                : 'Not connected'}
                          </p>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`hidden sm:inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold ${statusChip.cls}`}
                        >
                          {statusChip.label}
                        </span>

                        {!isConnected && (
                          <button
                            type="button"
                            onClick={() => onOpenConnectFlow(account)}
                            className="upload-studio-cyan-btn inline-flex h-7 items-center gap-1 rounded-md px-2 text-[10px] font-bold cursor-pointer"
                          >
                            <Link2 className="h-3 w-3 text-cyan-300" aria-hidden="true" />
                            <span>{isExpired ? 'Reconnect' : 'Connect'}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => openPreview(id)}
                          aria-label={`Preview ${getPlatformDisplayTitle(id)}`}
                          title={`Preview ${getPlatformDisplayTitle(id)}`}
                          className="flex h-8 w-8 items-center justify-center rounded-full border border-cyan-400/50 bg-[#070B22]/90 text-cyan-300 hover:border-cyan-300 hover:text-white cursor-pointer"
                        >
                          <Play className="h-3.5 w-3.5 fill-current ml-0.5" aria-hidden="true" />
                        </button>

                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${getPlatformDisplayTitle(id)} details`}
                          onClick={() => toggleExpand(id)}
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-200 hover:bg-white/10 hover:text-white cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Platform Preview & Edit Body */}
                    {isExpanded && (
                      <div className="border-t border-white/10 px-3 pb-3 pt-2.5 space-y-2.5">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                          <div className="min-w-0 flex-1 space-y-2.5">
                            {id === 'youtube' && (
                              <>
                                <div>
                                  <div className="flex items-center justify-between gap-2">
                                    <label
                                      htmlFor={`yt-title-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Title (Max 100 chars) *
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        ytTitleCount,
                                        YOUTUBE_TITLE_MAX_CHARS
                                      )}`}
                                    >
                                      {ytTitleCount} / {YOUTUBE_TITLE_MAX_CHARS}
                                    </span>
                                  </div>
                                  <input
                                    id={`yt-title-${modeType}`}
                                    type="text"
                                    value={youtube.title}
                                    onChange={(e) =>
                                      onYouTubeChange(
                                        {...youtube, title: e.target.value},
                                        'title'
                                      )
                                    }
                                    placeholder="Enter YouTube title (max 100 characters)"
                                    className={`upload-studio-input mt-1 h-9 w-full rounded-lg px-3 text-xs sm:text-sm ${
                                      ytTitleCount > YOUTUBE_TITLE_MAX_CHARS
                                        ? 'border-rose-400 focus:border-rose-400'
                                        : ''
                                    }`}
                                  />
                                </div>

                                <div>
                                  <div className="flex items-center justify-between gap-2">
                                    <label
                                      htmlFor={`yt-description-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Description
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        ytDescCount,
                                        YOUTUBE_DESCRIPTION_MAX_CHARS
                                      )}`}
                                    >
                                      {ytDescCount} / {YOUTUBE_DESCRIPTION_MAX_CHARS}
                                    </span>
                                  </div>
                                  <textarea
                                    id={`yt-description-${modeType}`}
                                    rows={3}
                                    value={youtube.description}
                                    onChange={(e) =>
                                      onYouTubeChange(
                                        {...youtube, description: e.target.value},
                                        'description'
                                      )
                                    }
                                    placeholder="YouTube description + auto-mapped #hashtags..."
                                    className="upload-studio-input mt-1 w-full rounded-lg px-3 py-2 text-xs sm:text-sm"
                                  />
                                </div>

                                <div>
                                  <div className="flex items-center justify-between gap-2 mb-1">
                                    <label
                                      htmlFor={`yt-tags-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Tags
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        ytTagsCount,
                                        YOUTUBE_TAGS_MAX_COUNT
                                      )}`}
                                    >
                                      {ytTagsCount} / {YOUTUBE_TAGS_MAX_COUNT}
                                    </span>
                                  </div>
                                  <TagChipsInput
                                    id={`yt-tags-${modeType}`}
                                    tags={youtube.tags}
                                    onChange={(nextTags) =>
                                      onYouTubeChange(
                                        {
                                          ...youtube,
                                          tags: mergePendingTags(nextTags, ''),
                                        },
                                        'tags'
                                      )
                                    }
                                    pendingText={ytPendingTag}
                                    onPendingTextChange={setYtPendingTag}
                                    placeholder="Add YouTube tags..."
                                    ariaLabel="YouTube tags"
                                  />
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                  <label
                                    htmlFor={`yt-privacy-${modeType}`}
                                    className="text-[11px] font-bold text-slate-200"
                                  >
                                    Privacy Visibility
                                  </label>
                                  <select
                                    id={`yt-privacy-${modeType}`}
                                    value={youtube.privacy}
                                    onChange={(e) =>
                                      onYouTubeChange({
                                        ...youtube,
                                        privacy: e.target.value as
                                          | 'public'
                                          | 'private'
                                          | 'unlisted',
                                      })
                                    }
                                    className="upload-studio-input h-8 rounded-lg px-2.5 text-xs font-semibold cursor-pointer"
                                  >
                                    <option value="public">Public</option>
                                    <option value="unlisted">Unlisted</option>
                                    <option value="private">Private</option>
                                  </select>
                                </div>
                              </>
                            )}

                            {id === 'facebook' && (
                              <>
                                <div>
                                  <div className="flex items-center justify-between gap-2">
                                    <label
                                      htmlFor={`fb-title-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Title
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        fbTitleCount,
                                        FACEBOOK_TITLE_MAX_CHARS
                                      )}`}
                                    >
                                      {fbTitleCount} / {FACEBOOK_TITLE_MAX_CHARS}
                                    </span>
                                  </div>
                                  <input
                                    id={`fb-title-${modeType}`}
                                    type="text"
                                    value={facebook.title ?? ''}
                                    onChange={(e) =>
                                      onFacebookChange(
                                        {...facebook, title: e.target.value},
                                        'title'
                                      )
                                    }
                                    placeholder="Enter Facebook video title (max 255 characters)"
                                    className={`upload-studio-input mt-1 h-9 w-full rounded-lg px-3 text-xs sm:text-sm ${
                                      fbTitleCount > FACEBOOK_TITLE_MAX_CHARS
                                        ? 'border-rose-400 focus:border-rose-400'
                                        : ''
                                    }`}
                                  />
                                </div>

                                <div>
                                  <div className="flex items-center justify-between gap-2">
                                    <label
                                      htmlFor={`fb-description-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Description
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        fbDescCount,
                                        FACEBOOK_DESCRIPTION_API_MAX_CHARS,
                                        FACEBOOK_DESCRIPTION_UI_MAX_CHARS
                                      )}`}
                                    >
                                      {fbDescCount} / {FACEBOOK_DESCRIPTION_UI_MAX_CHARS}
                                    </span>
                                  </div>
                                  <textarea
                                    id={`fb-description-${modeType}`}
                                    rows={3}
                                    value={facebook.caption}
                                    onChange={(e) =>
                                      onFacebookChange(
                                        {...facebook, caption: e.target.value},
                                        'caption'
                                      )
                                    }
                                    placeholder="Facebook Page post description + #hashtags..."
                                    className="upload-studio-input mt-1 w-full rounded-lg px-3 py-2 text-xs sm:text-sm"
                                  />
                                </div>

                                {!isShort && (
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label
                                      htmlFor="fb-publishing-type"
                                      className="text-[11px] font-bold text-slate-200"
                                    >
                                      Facebook Format
                                    </label>
                                    <select
                                      id="fb-publishing-type"
                                      value={facebook.publishingType}
                                      onChange={(e) =>
                                        onFacebookChange({
                                          ...facebook,
                                          publishingType: e.target.value as 'video' | 'reel',
                                        })
                                      }
                                      className="upload-studio-input h-8 rounded-lg px-2.5 text-xs font-semibold cursor-pointer"
                                    >
                                      <option value="video">Facebook Page Video</option>
                                      <option value="reel">Facebook Reel (3–90s vertical)</option>
                                    </select>
                                  </div>
                                )}
                              </>
                            )}

                            {id === 'instagram' && (
                              <>
                                <div>
                                  <div className="flex items-center justify-between gap-2">
                                    <label
                                      htmlFor={`ig-caption-${modeType}`}
                                      className="block text-[11px] font-bold text-slate-200"
                                    >
                                      Caption (Max 2,200 chars)
                                    </label>
                                    <span
                                      className={`text-[11px] tabular-nums ${counterTone(
                                        igCaptionCount,
                                        INSTAGRAM_CAPTION_MAX_CHARS
                                      )}`}
                                    >
                                      {igCaptionCount} / {INSTAGRAM_CAPTION_MAX_CHARS}
                                    </span>
                                  </div>
                                  <textarea
                                    id={`ig-caption-${modeType}`}
                                    rows={3}
                                    value={instagram.caption}
                                    onChange={(e) =>
                                      onInstagramChange(
                                        {...instagram, caption: e.target.value},
                                        'caption'
                                      )
                                    }
                                    placeholder="Instagram Reel caption (Title + Description + #hashtags)..."
                                    className={`upload-studio-input mt-1 w-full rounded-lg px-3 py-2 text-xs sm:text-sm ${
                                      igCaptionCount > INSTAGRAM_CAPTION_MAX_CHARS
                                        ? 'border-rose-400 focus:border-rose-400'
                                        : ''
                                    }`}
                                  />
                                </div>

                                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={instagram.shareToFeed}
                                    onChange={(e) =>
                                      onInstagramChange({
                                        ...instagram,
                                        shareToFeed: e.target.checked,
                                      })
                                    }
                                    className="h-4 w-4 accent-[#FF6A00]"
                                  />
                                  <span>Share Reel to Main Grid</span>
                                </label>
                              </>
                            )}
                          </div>

                          {/* Right-side Platform Thumbnail Preview */}
                          {getPlatformThumbPreview(id)}
                        </div>

                        {/* Inline Platform Validation Errors */}
                        {isEnabled && !check.valid && check.errors.length > 0 && (
                          <div className="rounded-lg border border-rose-400/40 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-medium text-rose-200">
                            {check.errors[0]}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Schedule Publish Section */}
          <section className="upload-studio-card rounded-2xl p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <CalendarClock className="h-4 w-4 text-cyan-300 shrink-0" aria-hidden="true" />
                <span className="font-display text-xs font-bold text-white sm:text-sm">
                  Schedule Publish
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={scheduleEnabled}
                  aria-label="Toggle Schedule Publish"
                  onClick={() => {
                    const next = !scheduleEnabled;
                    if (next && (!scheduleDate || !scheduleTime)) {
                      const def = getDefaultScheduleInputs(
                        scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE,
                        60
                      );
                      onScheduleDateTimeChange(def.date, def.time, def.timeZone);
                    }
                    onScheduleEnabledChange(next);
                  }}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                    scheduleEnabled ? 'bg-[#FF6A00]' : 'bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      scheduleEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div
                className={`flex flex-wrap items-center gap-2 transition-opacity ${
                  scheduleEnabled ? 'opacity-100' : 'opacity-50'
                }`}
              >
                <label className="upload-studio-input inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs">
                  <Calendar className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                  <input
                    type="date"
                    aria-label="Schedule publish date"
                    disabled={!scheduleEnabled}
                    value={scheduleDate}
                    onChange={(e) =>
                      onScheduleDateTimeChange(e.target.value, scheduleTime, scheduleTimezone)
                    }
                    className="bg-transparent text-xs text-white focus:outline-none disabled:cursor-not-allowed"
                  />
                </label>

                <label className="upload-studio-input inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs">
                  <Clock className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                  <input
                    type="time"
                    aria-label="Schedule publish time"
                    disabled={!scheduleEnabled}
                    value={scheduleTime}
                    onChange={(e) =>
                      onScheduleDateTimeChange(scheduleDate, e.target.value, scheduleTimezone)
                    }
                    className="bg-transparent text-xs text-white focus:outline-none disabled:cursor-not-allowed"
                  />
                </label>

                {scheduleEnabled && (
                  <select
                    aria-label="Schedule time zone"
                    value={scheduleTimezone}
                    onChange={(e) =>
                      onScheduleDateTimeChange(scheduleDate, scheduleTime, e.target.value)
                    }
                    className="upload-studio-input h-8 rounded-lg px-2 text-[11px] font-semibold cursor-pointer"
                  >
                    {SUPPORTED_TIMEZONES.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.shortLabel}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            {/* Platform Target Checkboxes */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/10 pt-2.5">
              {PLATFORM_LIST.map((id, idx) => {
                const isChecked = scheduleTargets[id];
                const isEnabled = getPlatformEnabled(id);
                const label =
                  id === 'youtube' ? 'YouTube' : id === 'facebook' ? 'Facebook' : 'Instagram';

                return (
                  <div key={id} className="flex items-center gap-3">
                    {idx > 0 && (
                      <span
                        className="hidden h-4 w-px bg-white/15 sm:inline-block"
                        aria-hidden="true"
                      />
                    )}
                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-white cursor-pointer">
                      <span
                        className={`relative flex h-4 w-4 items-center justify-center rounded border transition-colors ${
                          isChecked
                            ? 'border-[#FF6A00] bg-[#FF6A00] text-white'
                            : 'border-cyan-400/50 bg-[#070B22] text-transparent'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => onScheduleTargetChange(id, e.target.checked)}
                          className="sr-only"
                        />
                        <Check className="h-3 w-3 stroke-[3]" aria-hidden="true" />
                      </span>
                      <PlatformIcon platform={id} size="sm" />
                      <span className={!isEnabled ? 'text-slate-400' : 'text-white'}>
                        {label}
                      </span>
                    </label>
                  </div>
                );
              })}
            </div>

            {scheduleValidation && !scheduleValidation.valid && (
              <p className="text-[11px] font-semibold text-rose-300">
                {scheduleValidation.errors[0]}
              </p>
            )}

            {activeScheduledInstagram && (
              <div className="space-y-2 rounded-xl border border-cyan-400/25 bg-[#070B22]/75 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-bold text-slate-200">
                    Instagram Schedule Delivery
                  </p>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#05081A] p-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setIgUrlVerifyError(null);
                        onInstagramChange({...instagram, scheduleFallback: 'auto'});
                      }}
                      className={`h-7 rounded-md px-2.5 text-[11px] font-bold cursor-pointer ${
                        igScheduleMode === 'auto'
                          ? 'bg-[#FF6A00] text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Auto Publish
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIgUrlVerifyError(null);
                        setIgUrlVerifyResult(null);
                        onInstagramChange({...instagram, scheduleFallback: 'reminder'});
                      }}
                      className={`h-7 rounded-md px-2.5 text-[11px] font-bold cursor-pointer ${
                        igScheduleMode === 'reminder'
                          ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/40'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Scheduled Reminder
                    </button>
                  </div>
                </div>

                {igScheduleMode === 'auto' ? (
                  <div className="space-y-1.5">
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        type="url"
                        value={instagram.temporaryMediaUrl ?? ''}
                        onChange={(e) => {
                          setIgUrlVerifyError(null);
                          setIgUrlVerifyResult(null);
                          onInstagramChange({
                            ...instagram,
                            temporaryMediaUrl: e.target.value,
                            scheduleFallback: 'auto',
                          });
                        }}
                        placeholder="Optional public HTTPS MP4/MOV URL (or leave blank for device file)"
                        className="upload-studio-input h-8 flex-1 rounded-lg px-2.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={isVerifyingIgUrl}
                        onClick={() => void handleVerifyInstagramMediaUrl()}
                        className="upload-studio-cyan-btn inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:opacity-60 cursor-pointer"
                      >
                        {isVerifyingIgUrl ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Checking...
                          </>
                        ) : (
                          'Verify URL'
                        )}
                      </button>
                    </div>

                    {igUrlVerifyError ? (
                      <p className="text-[11px] font-semibold text-rose-300">
                        {igUrlVerifyError}
                      </p>
                    ) : igUrlVerifyResult?.accessible ? (
                      <p className="flex items-center gap-1 text-[11px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>Verified HTTPS Reel video.</span>
                      </p>
                    ) : igClientUrlCheck && !igClientUrlCheck.valid ? (
                      <p className="text-[11px] text-amber-200">{igClientUrlCheck.reason}</p>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-[11px] text-cyan-200/90">
                    Saves as a Scheduled Reminder in Content &amp; History for one-tap Instagram publishing.
                  </p>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Validation Blocking Alert Banner */}
      {validationError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-rose-400/45 bg-rose-500/15 p-3 text-xs font-medium text-rose-200"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-bold">{validationError}</p>
            {blockingValidationMessages.length > 1 && (
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-rose-100/90">
                {blockingValidationMessages.slice(0, 4).map((item, idx) => (
                  <li key={`${item.platform}-${idx}`}>
                    <span className="capitalize font-semibold">{item.platform}:</span>{' '}
                    {item.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Bottom Studio Status & Action Footer Bar */}
      <div className="upload-studio-card flex flex-col gap-3 rounded-2xl px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs font-semibold">
          <span
            className={`inline-flex items-center gap-1.5 ${
              hasAnyLimitViolation ? 'text-rose-300' : 'text-emerald-300'
            }`}
          >
            {hasAnyLimitViolation ? (
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {hasAnyLimitViolation ? 'Character Limit Exceeded' : 'Character Limit Valid'}
            </span>
          </span>

          <span
            className={`inline-flex items-center gap-1.5 ${
              thumbnail ? 'text-emerald-300' : 'text-slate-300'
            }`}
          >
            <CheckCircle2
              className={`h-4 w-4 shrink-0 ${thumbnail ? 'text-emerald-300' : 'text-slate-500'}`}
              aria-hidden="true"
            />
            <span>{thumbnail ? 'Thumbnail Ready' : 'Auto Video Cover'}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 text-slate-200">
            <CheckCircle2
              className={`h-4 w-4 shrink-0 ${
                connectedEnabledCount > 0 ? 'text-emerald-300' : 'text-amber-300'
              }`}
              aria-hidden="true"
            />
            <span>
              {connectedEnabledCount}/{liveValidation.enabledPlatforms.length || 0} Platforms Connected
            </span>
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:flex sm:items-center">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onSaveDraft}
            className="upload-studio-cyan-btn inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 font-display text-xs font-bold sm:text-sm disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Save className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
            <span>Save Draft</span>
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={onPublishAll}
            className="btn-studio-orange inline-flex h-11 items-center justify-center gap-2 rounded-xl px-5 font-display text-xs font-bold sm:text-sm disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {isSubmitting
                ? 'Publishing...'
                : scheduleEnabled
                  ? 'Schedule Publish'
                  : 'Publish All'}
            </span>
          </button>
        </div>
      </div>

      {/* Live Upload Progress Bars */}
      {youtubeProgress &&
        youtubeProgress.phase !== 'completed' &&
        youtubeProgress.phase !== 'failed' && (
          <div className="upload-studio-card rounded-2xl border-[#FF6A00]/45 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold text-white tabular-nums">
              <span>{youtubeProgress.message}</span>
              <span className="text-cyan-300">
                {youtubeProgress.percent}% ({formatFileSize(youtubeProgress.bytesUploaded)} /{' '}
                {formatFileSize(youtubeProgress.totalBytes)})
              </span>
            </div>
            <progress
              value={youtubeProgress.percent}
              max={100}
              aria-label="YouTube upload progress"
              className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
            />
          </div>
        )}

      {facebookProgress &&
        facebookProgress.phase !== 'completed' &&
        facebookProgress.phase !== 'failed' && (
          <div className="upload-studio-card rounded-2xl p-3 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold text-white tabular-nums">
              <span>{facebookProgress.message}</span>
              <span className="text-cyan-300">
                {facebookProgress.percent}% ({formatFileSize(facebookProgress.bytesUploaded)} /{' '}
                {formatFileSize(facebookProgress.totalBytes)})
              </span>
            </div>
            <progress
              value={facebookProgress.percent}
              max={100}
              aria-label="Facebook upload progress"
              className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
            />
          </div>
        )}

      {instagramProgress &&
        instagramProgress.phase !== 'completed' &&
        instagramProgress.phase !== 'failed' && (
          <div className="upload-studio-card rounded-2xl p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs font-bold text-white tabular-nums">
              <span>
                {instagramProgress.stageLabel}: {instagramProgress.message}
              </span>
              <span className="text-cyan-300">
                {instagramProgress.percent}% ({formatFileSize(instagramProgress.bytesUploaded)} /{' '}
                {formatFileSize(instagramProgress.totalBytes)})
              </span>
            </div>
            <progress
              value={instagramProgress.percent}
              max={100}
              aria-label="Instagram Reels upload progress"
              className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
            />
          </div>
        )}

      {Object.keys(thumbnailWarnings).length > 0 && (
        <div
          role="status"
          className="rounded-2xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs font-medium text-amber-200 space-y-1"
        >
          {PLATFORM_LIST.map((platform) =>
            thumbnailWarnings[platform] ? (
              <p key={platform}>
                <span className="font-bold capitalize">{platform}:</span>{' '}
                {thumbnailWarnings[platform]}
              </p>
            ) : null
          )}
        </div>
      )}

      {activeJob && (
        <div className="space-y-2.5">
          <PublishStatusCard
            job={activeJob}
            retryingPlatform={retryingPlatform}
            retryingThumbnailPlatform={retryingThumbnailPlatform}
            youtubeUploadProgress={youtubeProgress}
            facebookUploadProgress={facebookProgress}
            instagramUploadProgress={instagramProgress}
            onRetryPlatform={onRetryPlatform}
            onRetryThumbnailOnly={onRetryThumbnailOnly}
          />
          {secondaryJob && (
            <PublishStatusCard
              job={secondaryJob}
              retryingPlatform={retryingPlatform}
              retryingThumbnailPlatform={retryingThumbnailPlatform}
              onRetryPlatform={onRetryPlatform}
              onRetryThumbnailOnly={onRetryThumbnailOnly}
            />
          )}
          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="upload-studio-cyan-btn h-10 w-full rounded-xl text-xs font-bold cursor-pointer"
          >
            Open Content &amp; History
          </button>
        </div>
      )}

      {/* Video & Platform Preview Modal */}
      {previewPlatform && video && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Upload video preview"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
        >
          <div className="upload-studio-card w-full max-w-lg rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {previewPlatform !== 'all' && (
                  <PlatformIcon platform={previewPlatform} size="sm" />
                )}
                <h3 className="truncate font-display text-sm font-bold text-white">
                  {previewPlatform === 'all'
                    ? 'Video Preview'
                    : `${getPlatformDisplayTitle(previewPlatform)} Preview`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewPlatform(null)}
                aria-label="Close preview"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-hidden rounded-xl border border-cyan-400/35 bg-black">
              <video
                src={video.previewObjectUrl}
                poster={thumbnail?.previewObjectUrl}
                controls
                autoPlay
                playsInline
                className={`w-full bg-black ${
                  isShort ? 'mx-auto max-h-[360px] object-contain' : 'aspect-video object-contain'
                }`}
              />
            </div>

            <div className="rounded-xl bg-[#070B22]/90 p-3 text-xs space-y-1">
              <p className="font-bold text-white">
                {previewPlatform === 'youtube'
                  ? youtube.title || commonTitle || video.reference.fileName
                  : previewPlatform === 'facebook'
                    ? facebook.title || commonTitle || video.reference.fileName
                    : previewPlatform === 'instagram'
                      ? instagram.caption || commonTitle || video.reference.fileName
                      : commonTitle || video.reference.fileName}
              </p>
              {previewPlatform === 'youtube' && youtube.description && (
                <p className="text-slate-300 line-clamp-3 whitespace-pre-line">
                  {youtube.description}
                </p>
              )}
              {previewPlatform === 'facebook' && facebook.caption && (
                <p className="text-slate-300 line-clamp-3 whitespace-pre-line">
                  {facebook.caption}
                </p>
              )}
              <p className="text-[11px] text-cyan-300 tabular-nums">
                {formatDurationLabel(video.reference.durationSeconds)} ·{' '}
                {formatFileSize(video.reference.fileSizeBytes)}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
