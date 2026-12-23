import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {
  AlertCircle,
  BarChart3,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  Clapperboard,
  Clock,
  Copy,
  FileText,
  Pencil,
  Rocket,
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
} from '../services/mediaValidationService';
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
import {PublishStatusModal} from './PublishStatusModal';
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
  hasDraftContent?: boolean;
  draftAutoSavedAtMs?: number | null;
  onClearDraft?: () => void;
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
  allJobs?: PublishingJobRecord[];
  onRefreshJobs?: () => Promise<void> | void;
  retryingPlatform: PlatformId | null;
  retryingJobId?: string | null;
  retryingThumbnailPlatform?: 'youtube' | 'facebook' | null;
  onRetryPlatform: (job: PublishingJobRecord, platform: PlatformId) => void;
  onRetryThumbnailOnly?: (
    job: PublishingJobRecord,
    platform: 'youtube' | 'facebook'
  ) => void;
}

const PLATFORM_LIST: PlatformId[] = ['youtube', 'facebook', 'instagram'];

function counterTone(count: number, max: number, warnAt?: number): string {
  if (count > max) return 'text-rose-600 font-bold';
  if (warnAt !== undefined && count > warnAt) return 'text-amber-700 font-semibold';
  if (count > 0) return 'text-emerald-700 font-semibold';
  return 'text-slate-500';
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
  hasDraftContent = false,
  draftAutoSavedAtMs = null,
  onClearDraft,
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
  allJobs = [],
  onRefreshJobs,
  retryingPlatform,
  retryingJobId = null,
  retryingThumbnailPlatform = null,
  onRetryPlatform,
  onRetryThumbnailOnly,
}: UploadStudioFormProps) {
  const isShort = modeType === 'short';

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [draftYouTube, setDraftYouTube] = useState<YouTubeContentPayload>(youtube);
  const [draftFacebook, setDraftFacebook] = useState<FacebookContentPayload>(facebook);
  const [draftInstagram, setDraftInstagram] = useState<InstagramContentPayload>(instagram);
  const [draftYtPendingTag, setDraftYtPendingTag] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [clearDraftConfirmOpen, setClearDraftConfirmOpen] = useState(false);

  useEffect(() => {
    if (!editModalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEditModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [editModalOpen]);

  const openEditAllModal = () => {
    setDraftYouTube({...youtube, tags: [...youtube.tags]});
    setDraftFacebook({...facebook});
    setDraftInstagram({...instagram});
    setDraftYtPendingTag('');
    setEditModalOpen(true);
  };

  const handleSaveAllModal = () => {
    const finalizedYtTags = draftYtPendingTag.trim()
      ? mergePendingTags(draftYouTube.tags, draftYtPendingTag)
      : draftYouTube.tags;

    const nextYt: YouTubeContentPayload = {
      ...draftYouTube,
      tags: finalizedYtTags,
      hashtags: [],
    };
    const nextFb: FacebookContentPayload = {
      ...draftFacebook,
      hashtags: [],
    };
    const nextIg: InstagramContentPayload = {
      ...draftInstagram,
      hashtags: [],
    };

    const ytTitleChanged = nextYt.title !== youtube.title;
    const ytDescChanged = nextYt.description !== youtube.description;
    const ytTagsChanged =
      JSON.stringify(nextYt.tags) !== JSON.stringify(youtube.tags);
    const fbTitleChanged = (nextFb.title ?? '') !== (facebook.title ?? '');
    const fbDescChanged = nextFb.caption !== facebook.caption;
    const igCaptionChanged = nextIg.caption !== instagram.caption;

    onYouTubeChange(
      nextYt,
      ytTitleChanged ? 'title' : ytDescChanged ? 'description' : ytTagsChanged ? 'tags' : undefined
    );
    onFacebookChange(
      nextFb,
      fbTitleChanged ? 'title' : fbDescChanged ? 'caption' : undefined
    );
    onInstagramChange(
      nextIg,
      igCaptionChanged ? 'caption' : undefined
    );

    setEditModalOpen(false);
    setDraftYtPendingTag('');
    onNotify('All platform content saved.');
  };

  const getPlatformEnabled = (id: PlatformId): boolean =>
    id === 'youtube'
      ? youtube.enabled
      : id === 'facebook'
        ? facebook.enabled
        : instagram.enabled;

  const togglePlatformEnabled = (platform: PlatformId) => {
    if (platform === 'youtube') {
      const nextEnabled = !youtube.enabled;
      onYouTubeChange({...youtube, enabled: nextEnabled});
      onScheduleTargetChange('youtube', nextEnabled);
    } else if (platform === 'facebook') {
      const nextEnabled = !facebook.enabled;
      onFacebookChange({...facebook, enabled: nextEnabled});
      onScheduleTargetChange('facebook', nextEnabled);
    } else {
      const nextEnabled = !instagram.enabled;
      onInstagramChange({...instagram, enabled: nextEnabled});
      onScheduleTargetChange('instagram', nextEnabled);
    }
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

  const activeScheduledYoutube =
    scheduleEnabled && youtube.enabled && scheduleTargets.youtube;
  const activeScheduledFacebook =
    scheduleEnabled && facebook.enabled && scheduleTargets.facebook;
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
  const shortsWarnings = shortsFormatBar.filter(
    (item) => item.hasFormatWarning && item.errorMessage
  );
  const blockingValidationMessages = liveValidation.enabledPlatforms.flatMap((id) =>
    liveValidation.checks[id].errors.map((err) => ({platform: id, message: err}))
  );

  // Filter out non-blocking Facebook thumbnail warnings per user requirement
  const visibleThumbnailWarnings = PLATFORM_LIST.filter(
    (p) => p !== 'facebook' && Boolean(thumbnailWarnings[p])
  );

  const hasAnyManualEdit =
    manualEdits.youtubeTitle ||
    manualEdits.youtubeDescription ||
    manualEdits.youtubeTags ||
    manualEdits.facebookTitle ||
    manualEdits.facebookCaption ||
    manualEdits.instagramCaption;

  const hasLimitIssue =
    (youtube.enabled &&
      (youtube.title.length > YOUTUBE_TITLE_MAX_CHARS ||
        youtube.description.length > YOUTUBE_DESCRIPTION_MAX_CHARS ||
        youtube.tags.length > YOUTUBE_TAGS_MAX_COUNT)) ||
    (facebook.enabled &&
      ((facebook.title ?? '').length > FACEBOOK_TITLE_MAX_CHARS ||
        facebook.caption.length > FACEBOOK_DESCRIPTION_API_MAX_CHARS)) ||
    (instagram.enabled && instagram.caption.length > INSTAGRAM_CAPTION_MAX_CHARS);

  const disconnectedEnabled = PLATFORM_LIST.filter(
    (id) => getPlatformEnabled(id) && platforms[id].status !== 'connected'
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      {/* Top Glowing Hero Banner + Format Switcher (Mockup Screen 3) */}
      <section className="studio-hero-banner rounded-[22px] p-4 sm:p-5">
        <img
          src={
            isShort
              ? '/src/assets/images/keynote_live_stage_1796795141968.jpg'
              : '/src/assets/images/cinema_grading_suite_1796795141617.jpg'
          }
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-35 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-6 h-28 w-44 rounded-full bg-[#FF6A00]/45 blur-2xl"
        />
        <div className="relative z-10 flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5 min-w-0">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_24px_rgba(255,106,0,0.52)] ring-1 ring-white/25">
              {isShort ? (
                <Clapperboard className="h-7 w-7" aria-hidden="true" />
              ) : (
                <UploadCloud className="h-7 w-7" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <h1 className="font-display text-xl font-extrabold leading-tight tracking-tight text-white drop-shadow-[0_0_16px_rgba(255,176,32,0.28)] sm:text-2xl">
                {isShort ? 'Publish Shorts & Reels' : 'Publish Video'}
              </h1>
              <div className="mt-1.5 flex items-center gap-1.5">
                <PlatformIcon platform="youtube" size="sm" />
                <PlatformIcon platform="facebook" size="sm" />
                <PlatformIcon platform="instagram" size="sm" />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/15 bg-[#060E23]/85 p-1 backdrop-blur-xs shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('upload_video')}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3.5 font-display text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                !isShort
                  ? 'bg-gradient-to-r from-[#FF7B00] to-[#FF4D00] text-white shadow-[0_4px_14px_rgba(255,106,0,0.45)]'
                  : 'text-slate-200 hover:bg-white/10'
              }`}
            >
              <UploadCloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Video</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('upload_shorts')}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3.5 font-display text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                isShort
                  ? 'bg-gradient-to-r from-[#FF7B00] to-[#FF4D00] text-white shadow-[0_4px_14px_rgba(255,106,0,0.45)]'
                  : 'text-slate-200 hover:bg-white/10'
              }`}
            >
              <Clapperboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Shorts / Reels</span>
            </button>
          </div>
        </div>
      </section>

      {onClearDraft && hasDraftContent && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2 text-xs">
          <div className="inline-flex items-center gap-1.5 font-medium text-[#475569]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#16A34A]" aria-hidden="true" />
            <span>
              {draftAutoSavedAtMs
                ? `Draft auto-saved · ${new Date(draftAutoSavedAtMs).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}`
                : 'Draft auto-save active'}
            </span>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => setClearDraftConfirmOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-bold text-[#0A162E] hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Draft</span>
          </button>
        </div>
      )}

      {isShort && shortsWarnings.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 space-y-0.5"
        >
          {shortsWarnings.map((item) => (
            <p key={item.id}>
              <strong className="font-bold">{item.label}:</strong> {item.errorMessage}
            </p>
          ))}
        </div>
      )}

      {/* Steps 1 & 2: Video Upload & Thumbnail / Cover */}
      <VideoThumbnailPicker
        userId={userId}
        sourceType={isShort ? 'short' : 'video'}
        video={video}
        thumbnail={thumbnail}
        missingDeviceMediaNotice={missingDeviceMediaNotice}
        compactLayout={true}
        stepNumberStart={1}
        onVideoSelected={onVideoSelected}
        onThumbnailSelected={onThumbnailSelected}
        onRequestPreviewVideo={() => setPreviewOpen(true)}
      />

      {/* Step 3: Common Content (All Platforms) + Add to Platforms + Edit + Copy All */}
      <section className="upload-studio-card rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="studio-step-badge tabular-nums">
              3
            </span>
            <h2 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">
              Common Content{' '}
              <span className="text-xs font-normal text-slate-500">
                (All Platforms)
              </span>
            </h2>
          </div>

          {hasAnyManualEdit && (
            <span className="text-[11px] font-semibold text-[#FF6A00]">
              Custom edits saved
            </span>
          )}
        </div>

        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`common-title-${modeType}`}
                className="text-xs font-bold text-[#0A162E]"
              >
                Title *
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
              placeholder="Enter title for all platforms"
              className="upload-studio-input h-10 w-full rounded-xl px-3 text-sm"
            />
            {commonTitle.length > YOUTUBE_TITLE_MAX_CHARS && (
              <p className="mt-1 text-[11px] text-amber-800">
                YouTube automatically uses the first 100 characters; Facebook accepts up to 255.
              </p>
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`common-description-${modeType}`}
                className="text-xs font-bold text-[#0A162E]"
              >
                Description *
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
              rows={3}
              value={commonDescription}
              onChange={(e) => onCommonDescriptionChange(e.target.value)}
              placeholder="Write your description once — Copy All maps it to each platform cleanly..."
              className="upload-studio-input w-full rounded-xl px-3 py-2.5 text-sm leading-relaxed"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor={`common-tags-${modeType}`}
                className="text-xs font-bold text-[#0A162E]"
              >
                Tags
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
            <p className="mt-1 text-[11px] text-slate-500">
              Tags automatically convert to #hashtags when you tap Copy All.
            </p>
          </div>
        </div>

        {/* Add to Platforms + Edit + Copy All Action Row (exact mockup layout!) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold text-[#0A162E]">
              Add to Platforms:
            </span>
            <div className="flex items-center gap-2.5">
              {PLATFORM_LIST.map((id) => {
                const enabled = getPlatformEnabled(id);
                const label =
                  id === 'youtube' ? 'YouTube' : id === 'facebook' ? 'Facebook' : 'Instagram';
                return (
                  <label
                    key={id}
                    className="inline-flex items-center gap-1.5 cursor-pointer"
                    title={`Include ${label}`}
                  >
                    <span
                      className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                        enabled
                          ? 'border-[#FF6A00] bg-[#FF6A00] text-white'
                          : 'border-slate-300 bg-white text-transparent'
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Add to ${label}`}
                        checked={enabled}
                        onChange={() => togglePlatformEnabled(id)}
                        className="sr-only"
                      />
                      <Check className="h-3.5 w-3.5 stroke-[3]" aria-hidden="true" />
                    </span>
                    <PlatformIcon platform={id} size="sm" />
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openEditAllModal}
              className="btn-studio-outline-orange inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Edit</span>
            </button>

            <button
              type="button"
              onClick={onCopyAll}
              className="upload-studio-cyan-btn inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5 text-[#FF6A00] shrink-0" aria-hidden="true" />
              <span>Copy All</span>
            </button>
          </div>
        </div>

        {/* Quiet inline link only if an enabled platform still needs connection */}
        {disconnectedEnabled.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-[11px] text-amber-800">
            <span className="font-semibold">Needs connection:</span>
            {disconnectedEnabled.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => onOpenConnectFlow(platforms[id])}
                className="font-bold text-[#FF6A00] underline cursor-pointer capitalize"
              >
                Connect {id}
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Step 4: Schedule Publish */}
      <section className="upload-studio-card rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="studio-step-badge tabular-nums">
              4
            </span>
            <CalendarClock className="h-4 w-4 text-[#0A162E] shrink-0" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">
              Schedule Publish
            </h2>
          </div>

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
              scheduleEnabled ? 'bg-[#FF6A00]' : 'bg-slate-300'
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
          className={`space-y-3 transition-opacity ${
            scheduleEnabled ? 'opacity-100' : 'opacity-55'
          }`}
        >
          <div className="flex flex-wrap items-center gap-4">
            {PLATFORM_LIST.map((id) => {
              const isChecked = scheduleTargets[id];
              const label =
                id === 'youtube' ? 'YouTube' : id === 'facebook' ? 'Facebook' : 'Instagram';
              return (
                <label
                  key={id}
                  className="inline-flex items-center gap-2 text-xs font-semibold text-[#0A162E] cursor-pointer"
                >
                  <span
                    className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                      isChecked
                        ? 'border-[#FF6A00] bg-[#FF6A00] text-white'
                        : 'border-slate-300 bg-white text-transparent'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={(e) => onScheduleTargetChange(id, e.target.checked)}
                      className="sr-only"
                    />
                    <Check className="h-3.5 w-3.5 stroke-[3]" aria-hidden="true" />
                  </span>
                  <PlatformIcon platform={id} size="sm" />
                  <span>{label}</span>
                </label>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="upload-studio-input inline-flex h-10 items-center gap-2 rounded-xl px-3 text-xs">
              <Calendar className="h-4 w-4 text-[#FF6A00] shrink-0" aria-hidden="true" />
              <input
                type="date"
                aria-label="Schedule publish date"
                disabled={!scheduleEnabled}
                value={scheduleDate}
                onChange={(e) =>
                  onScheduleDateTimeChange(e.target.value, scheduleTime, scheduleTimezone)
                }
                className="w-full bg-transparent text-xs font-semibold text-[#0A162E] focus:outline-none disabled:cursor-not-allowed"
              />
            </label>

            <label className="upload-studio-input inline-flex h-10 items-center gap-2 rounded-xl px-3 text-xs">
              <Clock className="h-4 w-4 text-[#FF6A00] shrink-0" aria-hidden="true" />
              <input
                type="time"
                aria-label="Schedule publish time"
                disabled={!scheduleEnabled}
                value={scheduleTime}
                onChange={(e) =>
                  onScheduleDateTimeChange(scheduleDate, e.target.value, scheduleTimezone)
                }
                className="w-full bg-transparent text-xs font-semibold text-[#0A162E] focus:outline-none disabled:cursor-not-allowed"
              />
            </label>

            <select
              aria-label="Schedule time zone"
              disabled={!scheduleEnabled}
              value={scheduleTimezone}
              onChange={(e) =>
                onScheduleDateTimeChange(scheduleDate, scheduleTime, e.target.value)
              }
              className="upload-studio-input h-10 rounded-xl px-3 text-xs font-semibold cursor-pointer disabled:cursor-not-allowed"
            >
              {SUPPORTED_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.shortLabel}
                </option>
              ))}
            </select>
          </div>
        </div>

        {scheduleValidation && !scheduleValidation.valid && (
          <p className="text-xs font-semibold text-rose-700">
            {scheduleValidation.errors[0]}
          </p>
        )}

        {activeScheduledInstagram && (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-[#F8FAFC] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-[#0A162E]">
                Instagram Schedule Delivery
              </p>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-200/80 p-0.5">
                <button
                  type="button"
                  onClick={() =>
                    onInstagramChange({
                      ...instagram,
                      temporaryMediaUrl: null,
                      scheduleFallback: 'auto',
                    })
                  }
                  className={`h-7 rounded-md px-2.5 text-[11px] font-bold cursor-pointer ${
                    igScheduleMode === 'auto'
                      ? 'bg-[#FF6A00] text-white'
                      : 'text-slate-700 hover:text-[#0A162E]'
                  }`}
                >
                  Auto Publish
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onInstagramChange({
                      ...instagram,
                      temporaryMediaUrl: null,
                      scheduleFallback: 'reminder',
                    })
                  }
                  className={`h-7 rounded-md px-2.5 text-[11px] font-bold cursor-pointer ${
                    igScheduleMode === 'reminder'
                      ? 'bg-[#0A162E] text-white'
                      : 'text-slate-700 hover:text-[#0A162E]'
                  }`}
                >
                  Reminder
                </button>
              </div>
            </div>

            {igScheduleMode === 'auto' ? (
              <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-emerald-800">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
              </p>
            ) : (
              <p className="text-[11px] text-slate-600">
                Saves as a scheduled reminder in History for one-tap Instagram publishing.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Step 5: Publish */}
      <section className="upload-studio-card rounded-2xl p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="studio-step-badge tabular-nums">
              5
            </span>
            <Rocket className="h-4 w-4 text-[#0A162E] shrink-0" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-[#0A162E] sm:text-base">
              Publish
            </h2>
          </div>

          <span
            className={`inline-flex items-center gap-1 text-xs font-semibold ${
              hasLimitIssue ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {hasLimitIssue ? (
              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{hasLimitIssue ? 'Check limits in Edit' : 'Limits valid'}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {PLATFORM_LIST.map((id) => {
            const isChecked = scheduleTargets[id];
            const label =
              id === 'youtube' ? 'YouTube' : id === 'facebook' ? 'Facebook' : 'Instagram';
            return (
              <label
                key={id}
                className="inline-flex items-center gap-2 text-xs font-semibold text-[#0A162E] cursor-pointer"
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-md border transition-colors ${
                    isChecked
                      ? 'border-[#FF6A00] bg-[#FF6A00] text-white'
                      : 'border-slate-300 bg-white text-transparent'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={(e) => onScheduleTargetChange(id, e.target.checked)}
                    className="sr-only"
                  />
                  <Check className="h-3.5 w-3.5 stroke-[3]" aria-hidden="true" />
                </span>
                <PlatformIcon platform={id} size="sm" />
                <span>{label}</span>
              </label>
            );
          })}
        </div>

        {validationError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-medium text-rose-800"
          >
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-bold">{validationError}</p>
              {blockingValidationMessages.length > 1 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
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

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[148px_1fr]">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onSaveDraft}
            className="upload-studio-cyan-btn inline-flex h-12 items-center justify-center gap-2 rounded-full px-5 font-display text-sm font-bold disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            <Save className="h-4 w-4 shrink-0 text-[#0A162E]" aria-hidden="true" />
            <span>Save Draft</span>
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={onPublishAll}
            className="btn-studio-orange inline-flex h-12 items-center justify-center gap-2 rounded-full px-6 font-display text-sm font-extrabold disabled:opacity-60 cursor-pointer whitespace-nowrap"
          >
            {scheduleEnabled ? (
              <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Rocket className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {isSubmitting
                ? 'Publishing...'
                : scheduleEnabled
                  ? 'Schedule Publish'
                  : 'Publish All'}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setStatusModalOpen(true)}
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#FFD02C] via-[#FFC107] to-[#F5B400] px-5 text-[#0A162E] shadow-[0_8px_20px_rgba(245,180,0,0.32)] transition hover:brightness-105 active:scale-[0.99] cursor-pointer"
        >
          <BarChart3 className="h-4.5 w-4.5 shrink-0 text-[#0A162E]" aria-hidden="true" />
          <span className="font-display text-sm font-extrabold tracking-wide uppercase">
            STATUS
          </span>
          <span className="text-xs font-semibold text-[#0A162E]/85">
            Video / Reel Status
          </span>
        </button>
      </section>

      {/* Genuine non-Facebook thumbnail warnings only */}
      {visibleThumbnailWarnings.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-medium text-amber-900 space-y-1"
        >
          {visibleThumbnailWarnings.map((platform) => (
            <p key={platform}>
              <span className="font-bold capitalize">{platform}:</span>{' '}
              {thumbnailWarnings[platform]}
            </p>
          ))}
        </div>
      )}

      {/* Active Publishing Progress / Status Card */}
      {activeJob && (
        <div className="space-y-3">
          <PublishStatusCard
            job={activeJob}
            retryingPlatform={
              !retryingJobId || retryingJobId === activeJob.jobId
                ? retryingPlatform
                : null
            }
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
              retryingPlatform={
                retryingJobId === secondaryJob.jobId ? retryingPlatform : null
              }
              retryingThumbnailPlatform={retryingThumbnailPlatform}
              youtubeUploadProgress={youtubeProgress}
              facebookUploadProgress={facebookProgress}
              instagramUploadProgress={instagramProgress}
              onRetryPlatform={onRetryPlatform}
              onRetryThumbnailOnly={onRetryThumbnailOnly}
            />
          )}
          <button
            type="button"
            onClick={() => onNavigate('content')}
            className="btn-studio-navy h-11 w-full rounded-xl text-xs font-bold cursor-pointer"
          >
            Open Publishing History
          </button>
        </div>
      )}

      {/* SINGLE Working "Edit All Platforms" Popup Modal (exact mockup frame 3) */}
      {editModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit All Platforms"
            className="fixed inset-0 z-[60] flex flex-col justify-end overflow-hidden bg-[#0A162E]/70 px-0 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px_+_env(safe-area-inset-bottom))] backdrop-blur-xs sm:items-center sm:justify-center sm:px-4 sm:pt-4 lg:pb-4"
          >
            <div className="flex max-h-full min-h-0 w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white text-[#0F172A] shadow-[0_24px_60px_rgba(0,0,0,0.65)] sm:rounded-3xl">
            {/* Modal Header */}
            <div className="shrink-0 flex items-start justify-between gap-3 bg-gradient-to-r from-[#0A162E] via-[#132247] to-[#2B1248] px-5 py-4 text-white">
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_16px_rgba(255,106,0,0.45)]">
                  <Pencil className="h-5 w-5" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-extrabold text-white">
                    Edit All Platforms
                  </h2>
                  <p className="text-xs text-slate-300">
                    YouTube, Facebook &amp; Instagram content
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                aria-label="Close Edit All Platforms"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-white hover:bg-white/20 cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-5">
              {/* YouTube Section */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <PlatformIcon platform="youtube" size="sm" />
                  <h3 className="font-display text-sm font-bold text-[#0A162E]">
                    {isShort ? 'YouTube (Shorts)' : 'YouTube'}
                  </h3>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-yt-title-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Title (Max {YOUTUBE_TITLE_MAX_CHARS} chars)
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        draftYouTube.title.length,
                        YOUTUBE_TITLE_MAX_CHARS
                      )}`}
                    >
                      {draftYouTube.title.length} / {YOUTUBE_TITLE_MAX_CHARS}
                    </span>
                  </div>
                  <input
                    id={`modal-yt-title-${modeType}`}
                    type="text"
                    value={draftYouTube.title}
                    onChange={(e) =>
                      setDraftYouTube((prev) => ({...prev, title: e.target.value}))
                    }
                    placeholder="Enter YouTube title"
                    className={`upload-studio-input h-10 w-full rounded-xl px-3 text-sm ${
                      draftYouTube.title.length > YOUTUBE_TITLE_MAX_CHARS
                        ? 'border-rose-400 focus:border-rose-500'
                        : ''
                    }`}
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-yt-description-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Description (Max {YOUTUBE_DESCRIPTION_MAX_CHARS} chars)
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        draftYouTube.description.length,
                        YOUTUBE_DESCRIPTION_MAX_CHARS
                      )}`}
                    >
                      {draftYouTube.description.length} / {YOUTUBE_DESCRIPTION_MAX_CHARS}
                    </span>
                  </div>
                  <textarea
                    id={`modal-yt-description-${modeType}`}
                    rows={3}
                    value={draftYouTube.description}
                    onChange={(e) =>
                      setDraftYouTube((prev) => ({...prev, description: e.target.value}))
                    }
                    placeholder="YouTube description + #hashtags..."
                    className="upload-studio-input w-full rounded-xl px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-yt-tags-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Tags
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        draftYouTube.tags.length,
                        YOUTUBE_TAGS_MAX_COUNT
                      )}`}
                    >
                      {draftYouTube.tags.length} / {YOUTUBE_TAGS_MAX_COUNT}
                    </span>
                  </div>
                  <TagChipsInput
                    id={`modal-yt-tags-${modeType}`}
                    tags={draftYouTube.tags}
                    onChange={(tags) =>
                      setDraftYouTube((prev) => ({
                        ...prev,
                        tags: mergePendingTags(tags, ''),
                      }))
                    }
                    pendingText={draftYtPendingTag}
                    onPendingTextChange={setDraftYtPendingTag}
                    placeholder="Add YouTube tags..."
                    ariaLabel="YouTube tags"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <label
                    htmlFor={`modal-yt-privacy-${modeType}`}
                    className="text-xs font-bold text-[#0A162E]"
                  >
                    Privacy
                  </label>
                  <select
                    id={`modal-yt-privacy-${modeType}`}
                    value={draftYouTube.privacy}
                    onChange={(e) =>
                      setDraftYouTube((prev) => ({
                        ...prev,
                        privacy: e.target.value as 'public' | 'unlisted' | 'private',
                      }))
                    }
                    className="upload-studio-input h-9 rounded-xl px-3 text-xs font-semibold cursor-pointer"
                  >
                    <option value="public">Public</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="private">Private</option>
                  </select>
                </div>
              </div>

              <hr className="border-slate-200" />

              {/* Facebook Section */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <PlatformIcon platform="facebook" size="sm" />
                  <h3 className="font-display text-sm font-bold text-[#0A162E]">
                    {isShort || draftFacebook.publishingType === 'reel'
                      ? 'Facebook Page (Reel)'
                      : 'Facebook Page'}
                  </h3>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-fb-title-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Title (Max {FACEBOOK_TITLE_MAX_CHARS} chars)
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        (draftFacebook.title ?? '').length,
                        FACEBOOK_TITLE_MAX_CHARS
                      )}`}
                    >
                      {(draftFacebook.title ?? '').length} / {FACEBOOK_TITLE_MAX_CHARS}
                    </span>
                  </div>
                  <input
                    id={`modal-fb-title-${modeType}`}
                    type="text"
                    value={draftFacebook.title ?? ''}
                    onChange={(e) =>
                      setDraftFacebook((prev) => ({...prev, title: e.target.value}))
                    }
                    placeholder="Enter Facebook video title"
                    className={`upload-studio-input h-10 w-full rounded-xl px-3 text-sm ${
                      (draftFacebook.title ?? '').length > FACEBOOK_TITLE_MAX_CHARS
                        ? 'border-rose-400 focus:border-rose-500'
                        : ''
                    }`}
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-fb-description-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Description
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        draftFacebook.caption.length,
                        FACEBOOK_DESCRIPTION_API_MAX_CHARS,
                        FACEBOOK_DESCRIPTION_UI_MAX_CHARS
                      )}`}
                    >
                      {draftFacebook.caption.length} / {FACEBOOK_DESCRIPTION_UI_MAX_CHARS}
                    </span>
                  </div>
                  <textarea
                    id={`modal-fb-description-${modeType}`}
                    rows={3}
                    value={draftFacebook.caption}
                    onChange={(e) =>
                      setDraftFacebook((prev) => ({...prev, caption: e.target.value}))
                    }
                    placeholder="Facebook description + #hashtags..."
                    className="upload-studio-input w-full rounded-xl px-3 py-2 text-sm"
                  />
                </div>

                {!isShort && (
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="modal-fb-format"
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Facebook Format
                    </label>
                    <select
                      id="modal-fb-format"
                      value={draftFacebook.publishingType}
                      onChange={(e) =>
                        setDraftFacebook((prev) => ({
                          ...prev,
                          publishingType: e.target.value as 'video' | 'reel',
                        }))
                      }
                      className="upload-studio-input h-9 rounded-xl px-3 text-xs font-semibold cursor-pointer"
                    >
                      <option value="video">Facebook Page Video</option>
                      <option value="reel">Facebook Reel (3–90s vertical)</option>
                    </select>
                  </div>
                )}
              </div>

              <hr className="border-slate-200" />

              {/* Instagram Section */}
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <PlatformIcon platform="instagram" size="sm" />
                  <h3 className="font-display text-sm font-bold text-[#0A162E]">
                    Instagram {isShort ? '(Reel)' : ''}
                  </h3>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <label
                      htmlFor={`modal-ig-caption-${modeType}`}
                      className="text-xs font-bold text-[#0A162E]"
                    >
                      Caption (Max 2,200 chars)
                    </label>
                    <span
                      className={`text-[11px] tabular-nums ${counterTone(
                        draftInstagram.caption.length,
                        INSTAGRAM_CAPTION_MAX_CHARS
                      )}`}
                    >
                      {draftInstagram.caption.length} / {INSTAGRAM_CAPTION_MAX_CHARS}
                    </span>
                  </div>
                  <textarea
                    id={`modal-ig-caption-${modeType}`}
                    rows={3}
                    value={draftInstagram.caption}
                    onChange={(e) =>
                      setDraftInstagram((prev) => ({...prev, caption: e.target.value}))
                    }
                    placeholder="Instagram caption + #hashtags..."
                    className={`upload-studio-input w-full rounded-xl px-3 py-2 text-sm ${
                      draftInstagram.caption.length > INSTAGRAM_CAPTION_MAX_CHARS
                        ? 'border-rose-400 focus:border-rose-500'
                        : ''
                    }`}
                  />
                </div>

                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#0A162E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftInstagram.shareToFeed}
                    onChange={(e) =>
                      setDraftInstagram((prev) => ({
                        ...prev,
                        shareToFeed: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 accent-[#FF6A00]"
                  />
                  <span>Share Reel to Main Grid</span>
                </label>
              </div>
            </div>

            {/* Sticky Bottom Footer: Always Visible Cancel & Save All */}
            <div className="shrink-0 z-10 flex items-center gap-2.5 border-t border-slate-200 bg-white px-5 py-3">
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                className="inline-flex h-12 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-slate-100 px-5 font-display text-sm font-bold text-[#0A162E] hover:bg-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveAllModal}
                className="btn-studio-orange inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-full px-5 font-display text-sm font-extrabold cursor-pointer"
              >
                <Check className="h-4 w-4 stroke-[3]" aria-hidden="true" />
                <span>Save All</span>
              </button>
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* Responsive Publish Status Popup (Video Status & Reel Status) */}
      <PublishStatusModal
        isOpen={statusModalOpen}
        initialTab={isShort ? 'reel' : 'video'}
        onClose={() => setStatusModalOpen(false)}
        activeJob={activeJob}
        secondaryJob={secondaryJob}
        jobs={allJobs}
        previewThumbnailUrl={thumbnail?.previewObjectUrl ?? null}
        youtubeProgress={youtubeProgress}
        facebookProgress={facebookProgress}
        instagramProgress={instagramProgress}
        retryingPlatform={retryingPlatform}
        retryingJobId={retryingJobId}
        onRetryPlatform={onRetryPlatform}
        onRefreshStatus={onRefreshJobs}
      />

      {/* Video Preview Modal */}
      {previewOpen &&
        video &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Upload video preview"
            className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0A162E]/80 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur-xs"
          >
            <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-4 text-[#0F172A] shadow-2xl space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="truncate font-display text-sm font-bold text-[#0A162E]">
                  Video Preview
                </h3>
                <button
                  type="button"
                  onClick={() => setPreviewOpen(false)}
                  aria-label="Close preview"
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#0A162E] cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="overflow-hidden rounded-xl bg-black">
                <video
                  src={video.previewObjectUrl}
                  poster={thumbnail?.previewObjectUrl}
                  controls
                  autoPlay
                  playsInline
                  preload="metadata"
                  className={`w-full bg-black ${
                    isShort ? 'mx-auto max-h-[55dvh] object-contain' : 'aspect-video object-contain'
                  }`}
                />
              </div>

              <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3 text-xs space-y-1">
                <p className="font-bold text-[#0A162E]">
                  {commonTitle || video.reference.fileName}
                </p>
                <p className="text-[11px] text-slate-600 tabular-nums">
                  {formatDurationLabel(video.reference.durationSeconds)} ·{' '}
                  {formatFileSize(video.reference.fileSizeBytes)}
                </p>
              </div>
            </div>
          </div>,
          document.body
        )}

      {clearDraftConfirmOpen &&
        onClearDraft &&
        createPortal(
          <div
            className="fixed inset-0 z-[75] flex items-center justify-center bg-[#020617]/80 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[calc(68px+env(safe-area-inset-bottom)+0.75rem)] backdrop-blur-xs lg:pb-4"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="clear-draft-modal-title"
          >
            <div className="w-full max-w-md rounded-3xl bg-white p-5 text-[#0F172A] shadow-2xl space-y-4">
              <div className="space-y-1">
                <h2
                  id="clear-draft-modal-title"
                  className="font-display text-base font-extrabold text-[#0A162E]"
                >
                  Clear Draft &amp; Start New?
                </h2>
                <p className="text-xs leading-relaxed text-[#475569]">
                  This will remove your auto-saved draft text, selected media, and schedule settings from this upload form. Scheduled posts already in History will not be affected.
                </p>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setClearDraftConfirmOpen(false)}
                  className="h-10 flex-1 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
                >
                  Keep Draft
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setClearDraftConfirmOpen(false);
                    onClearDraft();
                  }}
                  className="h-10 flex-1 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
                >
                  Clear &amp; Start New
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
