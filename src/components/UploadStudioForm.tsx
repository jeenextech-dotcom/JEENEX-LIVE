import {useState} from 'react';
import {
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
  Layers,
  Link2,
  Loader2,
  Play,
  Save,
  Send,
  ShieldAlert,
  UploadCloud,
  X,
} from 'lucide-react';
import {formatDurationLabel, formatFileSize, validateTemporaryMediaUrlClient} from '../services/mediaValidationService';
import {
  validateInstagramScheduleMediaUrlViaBackend,
  type ValidateMediaUrlResult,
} from '../services/publishingApiService';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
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
import {mergePendingTags, YOUTUBE_TITLE_MAX_CHARS} from '../utils/uploadFormCopyAll';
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
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
  onYouTubeChange: (next: YouTubeContentPayload) => void;
  onFacebookChange: (next: FacebookContentPayload) => void;
  onInstagramChange: (next: InstagramContentPayload) => void;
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
  onRetryPlatform: (job: PublishingJobRecord, platform: PlatformId) => void;
}

const PLATFORM_LIST: PlatformId[] = ['youtube', 'facebook', 'instagram'];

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
  onRetryPlatform,
}: UploadStudioFormProps) {
  const isShort = modeType === 'short';

  // Section 3 requirement: Initially keep ALL platform details collapsed.
  const [expanded, setExpanded] = useState<Record<PlatformId, boolean>>({
    youtube: false,
    facebook: false,
    instagram: false,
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
  const ytTitleOverLimit = ytTitleCount > YOUTUBE_TITLE_MAX_CHARS;

  const getPlatformDisplayTitle = (id: PlatformId): string => {
    if (id === 'youtube') return isShort ? 'YouTube (Shorts)' : 'YouTube (Video)';
    if (id === 'facebook') {
      return isShort || facebook.publishingType === 'reel'
        ? 'Facebook (Reel)'
        : 'Facebook (Video)';
    }
    return isShort ? 'Instagram (Reel)' : 'Instagram (Video)';
  };

  const getPlatformEnabled = (id: PlatformId): boolean =>
    id === 'youtube'
      ? youtube.enabled
      : id === 'facebook'
        ? facebook.enabled
        : instagram.enabled;

  const shortsWarnings = shortsFormatBar.filter(
    (item) => item.hasFormatWarning && item.errorMessage
  );

  return (
    <div className="upload-studio-shell mx-auto w-full max-w-3xl rounded-3xl p-3 sm:p-4 space-y-3">
      {/* Top Format Switcher: Video vs Shorts / Reels */}
      <div className="upload-studio-card rounded-2xl p-1.5">
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#070B22]/90 p-1">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg px-3 font-display text-xs font-bold sm:text-sm whitespace-nowrap cursor-pointer transition-all ${
              !isShort
                ? 'btn-studio-orange'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <UploadCloud
              className={`h-4 w-4 shrink-0 ${!isShort ? 'text-white' : 'text-cyan-300'}`}
              aria-hidden="true"
            />
            <span>Video</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className={`inline-flex h-10 items-center justify-center gap-2 rounded-lg px-3 font-display text-xs font-bold sm:text-sm whitespace-nowrap cursor-pointer transition-all ${
              isShort
                ? 'btn-studio-orange'
                : 'text-slate-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Clapperboard
              className={`h-4 w-4 shrink-0 ${isShort ? 'text-white' : 'text-cyan-300'}`}
              aria-hidden="true"
            />
            <span>Shorts / Reels</span>
          </button>
        </div>
      </div>

      {/* Video & Thumbnail / Cover Picker (Preserves full upload/preview/IndexedDB flow) */}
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

      {isShort && shortsWarnings.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-200 space-y-0.5"
        >
          {shortsWarnings.map((item) => (
            <p key={item.id}>
              <strong className="font-bold">{item.label}:</strong> {item.errorMessage}
            </p>
          ))}
        </div>
      )}

      {/* Common Details (for all platforms) */}
      <section className="upload-studio-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="h-4 w-4 shrink-0 text-[#FF8533]" aria-hidden="true" />
            <h2 className="font-display text-xs font-bold text-white sm:text-sm truncate">
              Common Details{' '}
              <span className="font-normal text-slate-300">(for all platforms)</span>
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

        <div className="space-y-2">
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-[112px_1fr] sm:items-center sm:gap-2.5">
            <label
              htmlFor={`common-title-${modeType}`}
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-200"
            >
              <FileText className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
              <span>Title *</span>
            </label>
            <div className="relative">
              <input
                id={`common-title-${modeType}`}
                type="text"
                value={commonTitle}
                onChange={(e) => onCommonTitleChange(e.target.value)}
                placeholder="Enter common title for all platforms"
                className="upload-studio-input h-9 w-full rounded-lg px-3 pr-16 text-sm"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-medium text-cyan-300/80 tabular-nums">
                {commonTitle.length} chars
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1 sm:grid-cols-[112px_1fr] sm:items-start sm:gap-2.5">
            <label
              htmlFor={`common-description-${modeType}`}
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 sm:pt-2"
            >
              <AlignLeft className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
              <span>Description</span>
            </label>
            <textarea
              id={`common-description-${modeType}`}
              rows={2}
              value={commonDescription}
              onChange={(e) => onCommonDescriptionChange(e.target.value)}
              placeholder="Write common description (copied to YouTube Description)..."
              className="upload-studio-input w-full rounded-lg px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-1 gap-1 sm:grid-cols-[112px_1fr] sm:items-start sm:gap-2.5">
            <label
              htmlFor={`common-tags-${modeType}`}
              className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 sm:pt-2"
            >
              <Hash className="h-3.5 w-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
              <span>Tags</span>
            </label>
            <TagChipsInput
              id={`common-tags-${modeType}`}
              tags={commonTags}
              onChange={onCommonTagsChange}
              pendingText={pendingTagInput}
              onPendingTextChange={onPendingTagInputChange}
              placeholder="Add tags separated by comma or Enter"
              ariaLabel="Common tags"
            />
          </div>
        </div>
      </section>

      {/* Platform Details – Initially Collapsed Accordion Rows */}
      <section className="upload-studio-card rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Play className="h-4 w-4 text-[#FF8533] fill-current" aria-hidden="true" />
            <h2 className="font-display text-xs font-bold text-white sm:text-sm">
              Platform Details
            </h2>
          </div>
          <span className="text-[11px] text-slate-400">
            Tap arrow to customize per platform
          </span>
        </div>

        <div className="space-y-2">
          {PLATFORM_LIST.map((id) => {
            const isExpanded = expanded[id];
            const isEnabled = getPlatformEnabled(id);
            const account = platforms[id];
            const isConnected = account.status === 'connected';
            const isExpired = Boolean(account.isExpired);

            return (
              <div
                key={id}
                className={`rounded-xl transition-colors ${
                  isExpanded ? 'upload-studio-row-expanded' : 'upload-studio-row'
                }`}
              >
                {/* Compact Row Header: Switch + Icon + Label + Play/Preview + Expand/Collapse Arrow */}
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
                      <p className="truncate font-display text-xs font-bold text-white sm:text-sm">
                        {getPlatformDisplayTitle(id)}
                      </p>
                      <p className="truncate text-[10px] text-slate-400">
                        {!isEnabled
                          ? 'Disabled'
                          : isConnected
                            ? account.accountHandle || 'Connected'
                            : isExpired
                              ? 'Token expired'
                              : 'Not connected'}
                      </p>
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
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

                {/* Expanded Platform Details */}
                {isExpanded && (
                  <div className="space-y-2.5 border-t border-white/10 px-3 pb-3 pt-2.5">
                    {id === 'youtube' && (
                      <>
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`yt-title-${modeType}`}
                              className="block text-[11px] font-bold text-slate-200"
                            >
                              Title (Max 100 Characters) *
                            </label>
                            <span
                              className={`text-[11px] font-semibold tabular-nums ${
                                ytTitleOverLimit ? 'text-rose-300' : 'text-slate-300'
                              }`}
                            >
                              {ytTitleCount} / {YOUTUBE_TITLE_MAX_CHARS}
                            </span>
                          </div>
                          <input
                            id={`yt-title-${modeType}`}
                            type="text"
                            maxLength={YOUTUBE_TITLE_MAX_CHARS}
                            value={youtube.title}
                            onChange={(e) =>
                              onYouTubeChange({
                                ...youtube,
                                title: e.target.value.slice(0, YOUTUBE_TITLE_MAX_CHARS),
                              })
                            }
                            placeholder="Enter YouTube title (max 100 characters)"
                            className="upload-studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor={`yt-description-${modeType}`}
                            className="block text-[11px] font-bold text-slate-200"
                          >
                            Description
                          </label>
                          <textarea
                            id={`yt-description-${modeType}`}
                            rows={2}
                            maxLength={5000}
                            value={youtube.description}
                            onChange={(e) =>
                              onYouTubeChange({...youtube, description: e.target.value})
                            }
                            placeholder="YouTube description (include #hashtags directly here if desired)..."
                            className="upload-studio-input mt-1 w-full rounded-lg px-3 py-2 text-sm"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor={`yt-tags-${modeType}`}
                            className="mb-1 block text-[11px] font-bold text-slate-200"
                          >
                            Tags
                          </label>
                          <TagChipsInput
                            id={`yt-tags-${modeType}`}
                            tags={youtube.tags}
                            onChange={(nextTags) =>
                              onYouTubeChange({
                                ...youtube,
                                tags: mergePendingTags(nextTags, ''),
                              })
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
                                privacy: e.target.value as 'public' | 'private' | 'unlisted',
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
                      <div className="space-y-2.5">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`fb-title-${modeType}`}
                              className="block text-[11px] font-bold text-slate-200"
                            >
                              Title
                            </label>
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              {(facebook.title ?? '').length} chars
                            </span>
                          </div>
                          <input
                            id={`fb-title-${modeType}`}
                            type="text"
                            value={facebook.title ?? ''}
                            onChange={(e) =>
                              onFacebookChange({...facebook, title: e.target.value})
                            }
                            placeholder="Enter Facebook title"
                            className="upload-studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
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
                      </div>
                    )}

                    {id === 'instagram' && (
                      <div className="space-y-2.5">
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor={`ig-title-${modeType}`}
                              className="block text-[11px] font-bold text-slate-200"
                            >
                              Title
                            </label>
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              {instagram.caption.length} chars
                            </span>
                          </div>
                          <input
                            id={`ig-title-${modeType}`}
                            type="text"
                            value={instagram.caption}
                            onChange={(e) =>
                              onInstagramChange({...instagram, caption: e.target.value})
                            }
                            placeholder="Enter Instagram title"
                            className="upload-studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                          />
                        </div>

                        {isShort && (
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
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Common Schedule Publish Section */}
      <section className="upload-studio-card rounded-2xl p-3.5 space-y-2.5">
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
                  <span className="hidden h-4 w-px bg-white/15 sm:inline-block" aria-hidden="true" />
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

        {scheduleEnabled &&
          (scheduleTargets.youtube || scheduleTargets.facebook || scheduleTargets.instagram) &&
          (!youtube.enabled && scheduleTargets.youtube ||
            !facebook.enabled && scheduleTargets.facebook ||
            !instagram.enabled && scheduleTargets.instagram) && (
            <p className="text-[11px] text-amber-200/90">
              Only platforms both toggled ON in Platform Details and checked above will publish.
            </p>
          )}

        {scheduleValidation && !scheduleValidation.valid && (
          <p className="text-[11px] font-semibold text-rose-300">
            {scheduleValidation.errors[0]}
          </p>
        )}

        {/* Instagram Schedule Delivery Mode when Schedule is ON & Instagram is selected + enabled */}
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
                  <p className="text-[11px] font-semibold text-rose-300">{igUrlVerifyError}</p>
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

      {validationError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-2xl border border-rose-400/45 bg-rose-500/15 p-3 text-xs font-medium text-rose-200"
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" aria-hidden="true" />
          <span>{validationError}</span>
        </div>
      )}

      {/* Bottom Action Buttons: ONLY Publish All & Save Draft */}
      <div className="grid grid-cols-2 gap-3 pt-0.5">
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onPublishAll}
          className="btn-studio-orange flex h-12 items-center justify-center gap-2 rounded-xl px-4 font-display text-sm font-bold disabled:opacity-60 cursor-pointer"
        >
          <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{isSubmitting ? 'Publishing...' : 'Publish All'}</span>
        </button>

        <button
          type="button"
          disabled={isSubmitting}
          onClick={onSaveDraft}
          className="upload-studio-cyan-btn flex h-12 items-center justify-center gap-2 rounded-xl px-4 font-display text-sm font-bold disabled:opacity-60 cursor-pointer"
        >
          <Save className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
          <span>Save Draft</span>
        </button>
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
            youtubeUploadProgress={youtubeProgress}
            facebookUploadProgress={facebookProgress}
            instagramUploadProgress={instagramProgress}
            onRetryPlatform={onRetryPlatform}
          />
          {secondaryJob && (
            <PublishStatusCard
              job={secondaryJob}
              retryingPlatform={retryingPlatform}
              onRetryPlatform={onRetryPlatform}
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
                <p className="text-slate-300 line-clamp-3">{youtube.description}</p>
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
