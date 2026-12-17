import {useEffect, useState} from 'react';
import {UploadStudioForm} from '../components/UploadStudioForm';
import {
  createFileFromDeviceMediaRecord,
  getDeviceMediaRecord,
} from '../services/deviceMediaStorage';
import {validatePublishingClient} from '../services/mediaValidationService';
import {
  publishToSelectedPlatforms,
  retryFailedPlatformsOnJob,
} from '../services/multiPlatformPublishService';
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
  utcIsoToLocalInputs,
} from '../utils/scheduleTimezone';
import {
  applyCommonDetailsCopyAll,
  mergePendingTags,
  truncateYouTubeTitle,
} from '../utils/uploadFormCopyAll';

interface ShortsUploadScreenProps {
  userId: string;
  platforms: Record<PlatformId, PlatformAccount>;
  initialDraft?: PublishingJobRecord | null;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onJobSaved: (job: PublishingJobRecord) => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

export function ShortsUploadScreen({
  userId,
  platforms,
  initialDraft = null,
  onOpenConnectFlow,
  onJobSaved,
  onNavigate,
  onNotify,
}: ShortsUploadScreenProps) {
  const [video, setVideo] = useState<LocalVideoSelection | null>(null);
  const [thumbnail, setThumbnail] = useState<LocalThumbnailSelection | null>(null);

  const [commonTitle, setCommonTitle] = useState(
    initialDraft?.youtubeContent.title ||
      initialDraft?.facebookContent.title ||
      initialDraft?.instagramContent.caption ||
      ''
  );
  const [commonDescription, setCommonDescription] = useState(
    initialDraft?.youtubeContent.description ?? ''
  );
  const [commonTags, setCommonTags] = useState<string[]>(
    initialDraft?.youtubeContent.tags ?? ['shorts', 'reels']
  );
  const [pendingTagInput, setPendingTagInput] = useState('');

  const [youtubeContent, setYoutubeContent] = useState<YouTubeContentPayload>(
    initialDraft?.youtubeContent ?? {
      enabled: true,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
      title: '',
      description: '',
      hashtags: [],
      tags: ['shorts', 'reels'],
      privacy: 'public',
      thumbnailName: null,
    }
  );

  const [facebookContent, setFacebookContent] = useState<FacebookContentPayload>(
    initialDraft?.facebookContent ?? {
      enabled: true,
      pageId: platforms.facebook.accountId || null,
      pageName: platforms.facebook.accountHandle,
      title: '',
      caption: '',
      hashtags: [],
      publishingType: 'reel',
      coverImageName: null,
    }
  );

  const [instagramContent, setInstagramContent] = useState<InstagramContentPayload>(
    initialDraft?.instagramContent ?? {
      enabled: true,
      accountId: platforms.instagram.accountId || platforms.instagram.accountHandle,
      accountHandle: platforms.instagram.accountHandle,
      caption: '',
      hashtags: [],
      shareToFeed: true,
      coverImageName: null,
    }
  );

  const initialTz =
    initialDraft?.scheduleTimezone ??
    initialDraft?.youtubeContent.scheduleTimezone ??
    initialDraft?.facebookContent.scheduleTimezone ??
    initialDraft?.instagramContent.scheduleTimezone ??
    DEFAULT_SCHEDULE_TIMEZONE;

  const initialScheduleIso =
    initialDraft?.scheduledAt ??
    initialDraft?.youtubeContent.publishAt ??
    initialDraft?.facebookContent.publishAt ??
    initialDraft?.instagramContent.publishAt ??
    null;

  const initialScheduleInputs = (() => {
    if (initialScheduleIso) {
      try {
        return utcIsoToLocalInputs(initialScheduleIso, initialTz);
      } catch {
        // fallback below
      }
    }
    const def = getDefaultScheduleInputs(initialTz, 60);
    return {date: def.date, time: def.time};
  })();

  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(
    Boolean(initialScheduleIso)
  );
  const [scheduleDate, setScheduleDate] = useState<string>(initialScheduleInputs.date);
  const [scheduleTime, setScheduleTime] = useState<string>(initialScheduleInputs.time);
  const [scheduleTimezone, setScheduleTimezone] = useState<string>(initialTz);
  const [scheduleTargets, setScheduleTargets] = useState<Record<PlatformId, boolean>>({
    youtube: initialDraft ? initialDraft.youtubeContent.enabled : true,
    facebook: initialDraft ? initialDraft.facebookContent.enabled : true,
    instagram: initialDraft ? initialDraft.instagramContent.enabled : true,
  });

  const [validationError, setValidationError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<PublishingJobRecord | null>(null);
  const [secondaryJob, setSecondaryJob] = useState<PublishingJobRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [thumbnailWarnings, setThumbnailWarnings] = useState<
    Partial<Record<PlatformId, string>>
  >({});
  const [missingDeviceMediaNotice, setMissingDeviceMediaNotice] = useState<string | null>(null);
  const [sessionIdempotencyKey, setSessionIdempotencyKey] = useState(
    () => `short_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );

  useEffect(() => {
    if (initialDraft) return;
    setYoutubeContent((prev) => ({
      ...prev,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
    }));
    setFacebookContent((prev) => ({
      ...prev,
      pageId: platforms.facebook.accountId || null,
      pageName: platforms.facebook.accountHandle,
    }));
    setInstagramContent((prev) => ({
      ...prev,
      accountId: platforms.instagram.accountId || platforms.instagram.accountHandle,
      accountHandle: platforms.instagram.accountHandle,
    }));
  }, [
    initialDraft,
    platforms.youtube.accountId,
    platforms.youtube.accountHandle,
    platforms.facebook.accountId,
    platforms.facebook.accountHandle,
    platforms.instagram.accountId,
    platforms.instagram.accountHandle,
  ]);

  useEffect(() => {
    let active = true;
    const videoMediaId = initialDraft?.videoFileReference.deviceMediaId;
    const thumbMediaId = initialDraft?.thumbnailReference?.deviceMediaId;
    if (!videoMediaId && !thumbMediaId) {
      setMissingDeviceMediaNotice(null);
      return;
    }

    void Promise.all([
      videoMediaId ? getDeviceMediaRecord(videoMediaId, userId) : Promise.resolve(null),
      thumbMediaId ? getDeviceMediaRecord(thumbMediaId, userId) : Promise.resolve(null),
    ]).then(([videoRec, thumbRec]) => {
      if (!active) return;
      if (videoRec && initialDraft) {
        const restoredFile = createFileFromDeviceMediaRecord(videoRec);
        setVideo({
          file: restoredFile,
          previewObjectUrl: URL.createObjectURL(videoRec.blob),
          reference: {...initialDraft.videoFileReference},
        });
        setMissingDeviceMediaNotice(null);
      } else if (videoMediaId) {
        setMissingDeviceMediaNotice(
          `Saved draft video (${initialDraft?.videoFileReference.fileName ?? 'clip'}) was not found in this browser's IndexedDB storage. Re-select it from your device before publishing.`
        );
      }

      if (thumbRec && initialDraft?.thumbnailReference) {
        const restoredThumb = createFileFromDeviceMediaRecord(thumbRec);
        setThumbnail({
          file: restoredThumb,
          previewObjectUrl: URL.createObjectURL(thumbRec.blob),
          reference: {...initialDraft.thumbnailReference},
        });
      }
    });

    return () => {
      active = false;
    };
  }, [initialDraft, userId]);

  const effectiveVideoRef = video
    ? {
        ...video.reference,
        temporaryMediaUrl: null,
      }
    : initialDraft?.videoFileReference
      ? {
          ...initialDraft.videoFileReference,
          temporaryMediaUrl: null,
        }
      : null;

  const liveValidation = validatePublishingClient({
    sourceType: 'short',
    video: effectiveVideoRef,
    platforms,
    youtubeContent,
    facebookContent,
    instagramContent,
  });

  const shortsFormatBar = (
    [
      {
        id: 'youtube' as PlatformId,
        shortLabel: 'YT Shorts',
        label: 'YouTube Shorts',
        rule: '≤180s · 9:16/1:1',
      },
      {
        id: 'facebook' as PlatformId,
        shortLabel: 'FB Reels',
        label: 'Facebook Reels',
        rule: '3–90s · 9:16',
      },
      {
        id: 'instagram' as PlatformId,
        shortLabel: 'IG Reels',
        label: 'Instagram Reels',
        rule: '3–90s · 9:16',
      },
    ] as const
  ).map((item) => {
    const check = liveValidation.checks[item.id];
    const enabled =
      item.id === 'youtube'
        ? youtubeContent.enabled && scheduleTargets.youtube
        : item.id === 'facebook'
          ? facebookContent.enabled && scheduleTargets.facebook
          : instagramContent.enabled && scheduleTargets.instagram;
    const hasClipSelected = Boolean(effectiveVideoRef);
    const formatError = check.errors.find(
      (err) =>
        err.toLowerCase().includes('duration') ||
        err.toLowerCase().includes('aspect') ||
        err.toLowerCase().includes('format') ||
        err.toLowerCase().includes('size')
    );
    return {
      ...item,
      enabled,
      hasClipSelected,
      hasFormatWarning: Boolean(hasClipSelected && enabled && !check.valid && formatError),
      errorMessage: formatError,
    };
  });

  const handleCopyAll = () => {
    const flushedTags = mergePendingTags(commonTags, pendingTagInput);
    if (pendingTagInput.trim()) {
      setCommonTags(flushedTags);
      setPendingTagInput('');
    }

    const copied = applyCommonDetailsCopyAll({
      commonTitle,
      commonDescription,
      commonTags: flushedTags,
      youtube: youtubeContent,
      facebook: facebookContent,
      instagram: instagramContent,
    });

    setYoutubeContent(copied.youtube);
    setFacebookContent(copied.facebook);
    setInstagramContent(copied.instagram);

    onNotify(
      commonTitle.length > 100
        ? 'Copied Common Details (YouTube Shorts title set to first 100 characters; Facebook & Instagram received full title)'
        : 'Copied Common Details to YouTube Shorts, Facebook Reels & Instagram Reels'
    );
  };

  const handleSubmit = async (mode: 'draft' | 'publish') => {
    if (isSubmitting) return;
    setValidationError(null);

    if (!effectiveVideoRef) {
      setValidationError('Select a vertical Short / Reel clip before continuing.');
      return;
    }

    const flushedTags = mergePendingTags(commonTags, pendingTagInput);
    if (pendingTagInput.trim()) {
      setCommonTags(flushedTags);
      setPendingTagInput('');
    }

    let scheduledPublishAtIso: string | null = null;
    if (scheduleEnabled) {
      try {
        scheduledPublishAtIso = localDateTimeToUtcIso(
          scheduleDate,
          scheduleTime,
          scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE
        );
      } catch (err) {
        setValidationError(
          err instanceof Error
            ? err.message
            : 'Please enter a valid future schedule date and time.'
        );
        return;
      }
    }

    const effectiveYtEnabled = youtubeContent.enabled && scheduleTargets.youtube;
    const effectiveFbEnabled = facebookContent.enabled && scheduleTargets.facebook;
    const effectiveIgEnabled = instagramContent.enabled && scheduleTargets.instagram;

    const nextYoutube: YouTubeContentPayload = {
      ...youtubeContent,
      enabled: effectiveYtEnabled,
      title: youtubeContent.title.trim()
        ? youtubeContent.title.trim()
        : truncateYouTubeTitle(commonTitle.trim()),
      description: youtubeContent.description || commonDescription,
      tags: youtubeContent.tags.length > 0 ? youtubeContent.tags : flushedTags,
      hashtags: [],
      thumbnailName: thumbnail?.reference.fileName ?? youtubeContent.thumbnailName ?? null,
      publishAt: scheduleEnabled && effectiveYtEnabled ? scheduledPublishAtIso : null,
      scheduleTimezone:
        scheduleEnabled && effectiveYtEnabled ? scheduleTimezone : null,
    };

    const nextFacebook: FacebookContentPayload = {
      ...facebookContent,
      enabled: effectiveFbEnabled,
      pageId: platforms.facebook.accountId || facebookContent.pageId || null,
      pageName: platforms.facebook.accountId
        ? platforms.facebook.accountHandle
        : facebookContent.pageName,
      title: facebookContent.title?.trim()
        ? facebookContent.title.trim()
        : commonTitle.trim(),
      hashtags: [],
      publishingType: 'reel',
      coverImageName: thumbnail?.reference.fileName ?? facebookContent.coverImageName ?? null,
      publishAt: scheduleEnabled && effectiveFbEnabled ? scheduledPublishAtIso : null,
      scheduleTimezone:
        scheduleEnabled && effectiveFbEnabled ? scheduleTimezone : null,
    };

    const nextInstagram: InstagramContentPayload = {
      ...instagramContent,
      enabled: effectiveIgEnabled,
      caption: instagramContent.caption.trim()
        ? instagramContent.caption.trim()
        : commonTitle.trim(),
      hashtags: [],
      coverImageName: thumbnail?.reference.fileName ?? instagramContent.coverImageName ?? null,
      publishAt: scheduleEnabled && effectiveIgEnabled ? scheduledPublishAtIso : null,
      scheduleTimezone:
        scheduleEnabled && effectiveIgEnabled ? scheduleTimezone : null,
    };

    if (mode === 'publish') {
      const check = validatePublishingClient({
        sourceType: 'short',
        video: effectiveVideoRef,
        platforms,
        youtubeContent: nextYoutube,
        facebookContent: nextFacebook,
        instagramContent: nextInstagram,
      });

      if (check.enabledPlatforms.length === 0) {
        setValidationError(
          'Enable at least one platform in Platform Details and keep it checked under Schedule Publish.'
        );
        return;
      }

      if (
        check.enabledPlatforms.every((p) => !check.checks[p].valid) ||
        (scheduleEnabled && check.enabledPlatforms.some((p) => !check.checks[p].valid)) ||
        (nextInstagram.enabled && nextInstagram.publishAt && !check.checks.instagram.valid)
      ) {
        const firstErr =
          (nextInstagram.enabled && nextInstagram.publishAt
            ? check.checks.instagram.errors[0]
            : undefined) ||
          check.enabledPlatforms.flatMap((p) => check.checks[p].errors)[0];
        setValidationError(
          firstErr ?? 'Clip does not meet platform Shorts/Reels requirements.'
        );
        return;
      }
    }

    const hasScheduledTarget = Boolean(
      (nextYoutube.enabled && nextYoutube.publishAt) ||
        (nextFacebook.enabled && nextFacebook.publishAt) ||
        (nextInstagram.enabled && nextInstagram.publishAt)
    );

    setIsSubmitting(true);
    setSecondaryJob(null);
    setYoutubeProgress(null);
    setFacebookProgress(null);
    setInstagramProgress(null);
    setThumbnailWarnings({});
    try {
      const result = await publishToSelectedPlatforms({
        userId,
        idempotencyKey: `${sessionIdempotencyKey}_${mode}`,
        mode,
        sourceType: 'short',
        videoFileReference: effectiveVideoRef,
        thumbnailReference: thumbnail?.reference ?? initialDraft?.thumbnailReference ?? null,
        localVideoFile: video?.file,
        localThumbnailFile: thumbnail?.file,
        youtubeContent: nextYoutube,
        facebookContent: nextFacebook,
        instagramContent: nextInstagram,
        platforms,
        onYouTubeProgress: setYoutubeProgress,
        onYouTubeThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, youtube: warn}));
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, facebook: warn}));
          onNotify(warn);
        },
        onInstagramProgress: setInstagramProgress,
        onInstagramThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, instagram: warn}));
          onNotify(warn);
        },
        onAdditionalJobCreated: (extraJob) => {
          setSecondaryJob(extraJob);
          onJobSaved(extraJob);
        },
      });
      setActiveJob(result);
      onJobSaved(result);
      onNotify(
        mode === 'draft'
          ? 'Short / Reel draft saved'
          : hasScheduledTarget
            ? 'Shorts / Reels publishing & schedule submitted'
            : 'Shorts / Reels publishing job submitted'
      );
    } catch (error) {
      setSessionIdempotencyKey(
        `short_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      );
      setValidationError(
        error instanceof Error ? error.message : 'Unable to submit Shorts / Reels job.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRetry = async (job: PublishingJobRecord, platform: PlatformId) => {
    setRetryingPlatform(platform);
    setThumbnailWarnings((prev) => {
      const next = {...prev};
      delete next[platform];
      return next;
    });
    if (platform === 'youtube') setYoutubeProgress(null);
    if (platform === 'facebook') setFacebookProgress(null);
    if (platform === 'instagram') setInstagramProgress(null);

    try {
      const updated = await retryFailedPlatformsOnJob(job, [platform], platforms, {
        localVideoFile: video?.file,
        localThumbnailFile: thumbnail?.file,
        onYouTubeProgress: setYoutubeProgress,
        onYouTubeThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, youtube: warn}));
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, facebook: warn}));
          onNotify(warn);
        },
        onInstagramProgress: setInstagramProgress,
        onInstagramThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, instagram: warn}));
          onNotify(warn);
        },
      });
      setActiveJob(updated);
      onJobSaved(updated);
      onNotify(`Retried ${platform} Reel upload`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  return (
    <UploadStudioForm
      modeType="short"
      userId={userId}
      platforms={platforms}
      video={video}
      thumbnail={thumbnail}
      missingDeviceMediaNotice={missingDeviceMediaNotice}
      onVideoSelected={setVideo}
      onThumbnailSelected={setThumbnail}
      commonTitle={commonTitle}
      onCommonTitleChange={setCommonTitle}
      commonDescription={commonDescription}
      onCommonDescriptionChange={setCommonDescription}
      commonTags={commonTags}
      onCommonTagsChange={setCommonTags}
      pendingTagInput={pendingTagInput}
      onPendingTagInputChange={setPendingTagInput}
      onCopyAll={handleCopyAll}
      youtube={youtubeContent}
      facebook={facebookContent}
      instagram={instagramContent}
      onYouTubeChange={setYoutubeContent}
      onFacebookChange={setFacebookContent}
      onInstagramChange={setInstagramContent}
      scheduleEnabled={scheduleEnabled}
      onScheduleEnabledChange={setScheduleEnabled}
      scheduleDate={scheduleDate}
      scheduleTime={scheduleTime}
      scheduleTimezone={scheduleTimezone}
      onScheduleDateTimeChange={(date, time, tz) => {
        setScheduleDate(date);
        setScheduleTime(time);
        setScheduleTimezone(tz);
      }}
      scheduleTargets={scheduleTargets}
      onScheduleTargetChange={(platform, checked) =>
        setScheduleTargets((prev) => ({...prev, [platform]: checked}))
      }
      isSubmitting={isSubmitting}
      validationError={validationError}
      onPublishAll={() => void handleSubmit('publish')}
      onSaveDraft={() => void handleSubmit('draft')}
      onNavigate={onNavigate}
      onOpenConnectFlow={onOpenConnectFlow}
      onNotify={onNotify}
      shortsFormatBar={shortsFormatBar}
      youtubeProgress={youtubeProgress}
      facebookProgress={facebookProgress}
      instagramProgress={instagramProgress}
      thumbnailWarnings={thumbnailWarnings}
      activeJob={activeJob}
      secondaryJob={secondaryJob}
      retryingPlatform={retryingPlatform}
      onRetryPlatform={handleRetry}
    />
  );
}
