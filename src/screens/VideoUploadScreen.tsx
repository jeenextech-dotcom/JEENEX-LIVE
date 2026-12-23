import {useEffect, useRef, useState} from 'react';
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
import {retryPlatformThumbnailOnly} from '../services/publishingApiService';
import {
  buildUploadDraftKey,
  clearUploadDraft,
  hasMeaningfulUploadDraftContent,
  loadUploadDraft,
  saveUploadDraft,
  saveUploadDraftSync,
  type UploadFormDraftRecord,
} from '../services/uploadDraftStorage';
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
  ThumbnailReference,
  VideoFileReference,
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
  buildInstagramCombinedCaption,
  DEFAULT_MANUAL_PLATFORM_EDITS,
  mergeDescriptionWithHashtags,
  mergePendingTags,
  truncateYouTubeTitle,
  type ManualPlatformEdits,
} from '../utils/uploadFormCopyAll';
import {
  createUniqueIdempotencyKey,
  filterRetryablePlatforms,
} from '../utils/publishingJobState';

interface VideoUploadScreenProps {
  userId: string;
  platforms: Record<PlatformId, PlatformAccount>;
  initialDraft?: PublishingJobRecord | null;
  publishingJobs?: PublishingJobRecord[];
  onRefreshJobs?: () => Promise<void> | void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onJobSaved: (job: PublishingJobRecord) => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

export function VideoUploadScreen({
  userId,
  platforms,
  initialDraft = null,
  publishingJobs = [],
  onRefreshJobs,
  onOpenConnectFlow,
  onJobSaved,
  onNavigate,
  onNotify,
}: VideoUploadScreenProps) {
  const [video, setVideo] = useState<LocalVideoSelection | null>(null);
  const [thumbnail, setThumbnail] = useState<LocalThumbnailSelection | null>(null);

  const [commonTitle, setCommonTitle] = useState(
    initialDraft?.youtubeContent.title ||
      initialDraft?.facebookContent.title ||
      initialDraft?.instagramContent.caption ||
      ''
  );
  const [commonDescription, setCommonDescription] = useState(
    initialDraft?.youtubeContent.description ||
      initialDraft?.facebookContent.caption ||
      ''
  );
  const [commonTags, setCommonTags] = useState<string[]>(
    initialDraft?.youtubeContent.tags ?? ['jeenex', 'creator']
  );
  const [pendingTagInput, setPendingTagInput] = useState('');

  const [manualEdits, setManualEdits] = useState<ManualPlatformEdits>(() =>
    initialDraft
      ? {
          youtubeTitle: Boolean(initialDraft.youtubeContent.title),
          youtubeDescription: Boolean(initialDraft.youtubeContent.description),
          youtubeTags: initialDraft.youtubeContent.tags.length > 0,
          facebookTitle: Boolean(initialDraft.facebookContent.title),
          facebookCaption: Boolean(initialDraft.facebookContent.caption),
          instagramCaption: Boolean(initialDraft.instagramContent.caption),
        }
      : {...DEFAULT_MANUAL_PLATFORM_EDITS}
  );

  const [youtubeContent, setYoutubeContent] = useState<YouTubeContentPayload>(
    initialDraft?.youtubeContent ?? {
      enabled: true,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
      title: '',
      description: '',
      hashtags: [],
      tags: ['jeenex', 'creator'],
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
      publishingType: 'video',
      coverImageName: null,
    }
  );

  const [instagramContent, setInstagramContent] = useState<InstagramContentPayload>(
    initialDraft?.instagramContent ?? {
      enabled: false,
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
    instagram: initialDraft ? initialDraft.instagramContent.enabled : false,
  });

  const [validationError, setValidationError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<PublishingJobRecord | null>(null);
  const [secondaryJob, setSecondaryJob] = useState<PublishingJobRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [retryingThumbnailPlatform, setRetryingThumbnailPlatform] = useState<
    'youtube' | 'facebook' | null
  >(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [thumbnailWarnings, setThumbnailWarnings] = useState<
    Partial<Record<PlatformId, string>>
  >({});
  const [missingDeviceMediaNotice, setMissingDeviceMediaNotice] = useState<string | null>(null);
  const [restoredVideoRef, setRestoredVideoRef] = useState<VideoFileReference | null>(null);
  const [restoredThumbRef, setRestoredThumbRef] = useState<ThumbnailReference | null>(null);
  const [draftAutoSavedAtMs, setDraftAutoSavedAtMs] = useState<number | null>(null);
  const [sessionIdempotencyKey, setSessionIdempotencyKey] = useState(() =>
    createUniqueIdempotencyKey('vid')
  );

  const hasHydratedRef = useRef(false);
  const suppressSaveRef = useRef(false);
  const latestTimestampRef = useRef(0);
  const latestDraftRef = useRef<UploadFormDraftRecord | null>(null);
  const createdObjectUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    const urls = createdObjectUrlsRef.current;
    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url);
      }
      urls.length = 0;
    };
  }, []);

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

    const hydrateMedia = async (
      videoRef: VideoFileReference | null,
      thumbRef: ThumbnailReference | null
    ) => {
      const videoMediaId = videoRef?.deviceMediaId;
      const thumbMediaId = thumbRef?.deviceMediaId;
      if (!videoMediaId && !thumbMediaId) {
        if (active) setMissingDeviceMediaNotice(null);
        return;
      }

      const [videoRec, thumbRec] = await Promise.all([
        videoMediaId ? getDeviceMediaRecord(videoMediaId, userId) : Promise.resolve(null),
        thumbMediaId ? getDeviceMediaRecord(thumbMediaId, userId) : Promise.resolve(null),
      ]);
      if (!active) return;

      if (videoRec && videoRef) {
        const restoredFile = createFileFromDeviceMediaRecord(videoRec);
        const previewUrl = URL.createObjectURL(videoRec.blob);
        createdObjectUrlsRef.current.push(previewUrl);
        setVideo({
          file: restoredFile,
          previewObjectUrl: previewUrl,
          reference: {...videoRef},
        });
        setMissingDeviceMediaNotice(null);
      } else if (videoMediaId) {
        setMissingDeviceMediaNotice(
          `Saved draft video (${videoRef?.fileName ?? 'video'}) was not found in this browser's IndexedDB storage. Re-select it from your device before publishing.`
        );
      }

      if (thumbRec && thumbRef) {
        const restoredThumb = createFileFromDeviceMediaRecord(thumbRec);
        const thumbPreviewUrl = URL.createObjectURL(thumbRec.blob);
        createdObjectUrlsRef.current.push(thumbPreviewUrl);
        setThumbnail({
          file: restoredThumb,
          previewObjectUrl: thumbPreviewUrl,
          reference: {...thumbRef},
        });
      }
    };

    if (initialDraft) {
      hasHydratedRef.current = false;
      void hydrateMedia(
        initialDraft.videoFileReference,
        initialDraft.thumbnailReference ?? null
      );
      return () => {
        active = false;
      };
    }

    hasHydratedRef.current = false;
    void loadUploadDraft(userId, 'video').then(async (saved) => {
      if (!active) return;
      if (saved) {
        latestTimestampRef.current = Math.max(latestTimestampRef.current, saved.updatedAtMs);
        setDraftAutoSavedAtMs(saved.updatedAtMs);
        setCommonTitle(saved.commonTitle);
        setCommonDescription(saved.commonDescription);
        setCommonTags(saved.commonTags);
        setPendingTagInput(saved.pendingTagInput);
        setManualEdits(saved.manualEdits);
        setYoutubeContent(saved.youtubeContent);
        setFacebookContent(saved.facebookContent);
        setInstagramContent(saved.instagramContent);
        setScheduleEnabled(saved.scheduleEnabled);
        setScheduleDate(saved.scheduleDate);
        setScheduleTime(saved.scheduleTime);
        setScheduleTimezone(saved.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE);
        setScheduleTargets(saved.scheduleTargets);
        if (saved.sessionIdempotencyKey) {
          setSessionIdempotencyKey(saved.sessionIdempotencyKey);
        }
        setRestoredVideoRef(saved.videoReference);
        setRestoredThumbRef(saved.thumbnailReference);
        if (hasMeaningfulUploadDraftContent(saved)) {
          onNotify('Restored your unfinished video draft');
        }
        await hydrateMedia(saved.videoReference, saved.thumbnailReference);
      }
      if (active) {
        hasHydratedRef.current = true;
      }
    });

    return () => {
      active = false;
    };
  }, [initialDraft, userId]);

  const draftVideoRef = video?.reference ?? restoredVideoRef ?? initialDraft?.videoFileReference ?? null;
  const draftThumbRef = thumbnail?.reference ?? restoredThumbRef ?? initialDraft?.thumbnailReference ?? null;

  const hasDraftContent = hasMeaningfulUploadDraftContent({
    videoReference: draftVideoRef,
    thumbnailReference: draftThumbRef,
    commonTitle,
    commonDescription,
    pendingTagInput,
    youtubeContent,
    facebookContent,
    instagramContent,
    scheduleEnabled,
  });

  useEffect(() => {
    if (initialDraft || !hasHydratedRef.current || suppressSaveRef.current) return;
    if (!hasDraftContent) {
      latestDraftRef.current = null;
      return;
    }

    const nextTimestamp = Math.max(Date.now(), latestTimestampRef.current + 1);
    latestTimestampRef.current = nextTimestamp;

    const draft: UploadFormDraftRecord = {
      version: 1,
      draftKey: buildUploadDraftKey(userId, 'video'),
      userId,
      modeType: 'video',
      updatedAtMs: nextTimestamp,
      sessionIdempotencyKey,
      videoReference: draftVideoRef,
      thumbnailReference: draftThumbRef,
      commonTitle,
      commonDescription,
      commonTags,
      pendingTagInput,
      manualEdits,
      youtubeContent,
      facebookContent,
      instagramContent,
      scheduleEnabled,
      scheduleDate,
      scheduleTime,
      scheduleTimezone,
      scheduleTargets,
    };
    latestDraftRef.current = draft;

    const timer = window.setTimeout(() => {
      if (suppressSaveRef.current) return;
      void saveUploadDraft(draft).then((ok) => {
        if (ok) setDraftAutoSavedAtMs(draft.updatedAtMs);
      });
    }, 300);

    return () => window.clearTimeout(timer);
  }, [
    initialDraft,
    userId,
    hasDraftContent,
    sessionIdempotencyKey,
    draftVideoRef,
    draftThumbRef,
    commonTitle,
    commonDescription,
    commonTags,
    pendingTagInput,
    manualEdits,
    youtubeContent,
    facebookContent,
    instagramContent,
    scheduleEnabled,
    scheduleDate,
    scheduleTime,
    scheduleTimezone,
    scheduleTargets,
  ]);

  useEffect(() => {
    if (initialDraft) return;
    const flushDraft = () => {
      if (!hasHydratedRef.current || suppressSaveRef.current || !latestDraftRef.current) {
        return;
      }
      saveUploadDraftSync(latestDraftRef.current);
      void saveUploadDraft(latestDraftRef.current);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDraft();
      }
    };
    window.addEventListener('pagehide', flushDraft);
    window.addEventListener('beforeunload', flushDraft);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      window.removeEventListener('beforeunload', flushDraft);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushDraft();
    };
  }, [initialDraft]);

  const markDraftEdited = () => {
    suppressSaveRef.current = false;
  };

  const syncUntouchedPlatforms = (
    nextTitle: string,
    nextDescription: string,
    nextTags: string[]
  ) => {
    const synced = applyCommonDetailsCopyAll({
      commonTitle: nextTitle,
      commonDescription: nextDescription,
      commonTags: nextTags,
      youtube: youtubeContent,
      facebook: facebookContent,
      instagram: instagramContent,
      respectManualEdits: manualEdits,
    });
    setYoutubeContent(synced.youtube);
    setFacebookContent(synced.facebook);
    setInstagramContent(synced.instagram);
  };

  const handleCommonTitleChange = (nextTitle: string) => {
    markDraftEdited();
    setCommonTitle(nextTitle);
    syncUntouchedPlatforms(nextTitle, commonDescription, commonTags);
  };

  const handleCommonDescriptionChange = (nextDescription: string) => {
    markDraftEdited();
    setCommonDescription(nextDescription);
    syncUntouchedPlatforms(commonTitle, nextDescription, commonTags);
  };

  const handleCommonTagsChange = (nextTags: string[]) => {
    markDraftEdited();
    setCommonTags(nextTags);
    syncUntouchedPlatforms(commonTitle, commonDescription, nextTags);
  };

  const handleCopyAll = () => {
    markDraftEdited();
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

    setManualEdits({...DEFAULT_MANUAL_PLATFORM_EDITS});
    setYoutubeContent(copied.youtube);
    setFacebookContent(copied.facebook);
    setInstagramContent(copied.instagram);

    onNotify(
      commonTitle.length > 100
        ? 'Smart Copy All applied (YouTube title trimmed to 100 chars; #tags mapped cleanly)'
        : 'Copied Common Content & #tags to YouTube, Facebook & Instagram'
    );
  };

  const handleResetCommon = () => {
    markDraftEdited();
    setCommonTitle('');
    setCommonDescription('');
    setCommonTags([]);
    setPendingTagInput('');
    setManualEdits({...DEFAULT_MANUAL_PLATFORM_EDITS});
    setYoutubeContent((prev) => ({...prev, title: '', description: '', tags: []}));
    setFacebookContent((prev) => ({...prev, title: '', caption: ''}));
    setInstagramContent((prev) => ({...prev, caption: ''}));
    setValidationError(null);
    onNotify('Reset Common Content & synced platform fields');
  };

  const handleClearDraft = () => {
    suppressSaveRef.current = true;
    latestDraftRef.current = null;
    setVideo(null);
    setThumbnail(null);
    setRestoredVideoRef(null);
    setRestoredThumbRef(null);
    setMissingDeviceMediaNotice(null);
    setCommonTitle('');
    setCommonDescription('');
    setCommonTags(['jeenex', 'creator']);
    setPendingTagInput('');
    setManualEdits({...DEFAULT_MANUAL_PLATFORM_EDITS});
    setYoutubeContent({
      enabled: true,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
      title: '',
      description: '',
      hashtags: [],
      tags: ['jeenex', 'creator'],
      privacy: 'public',
      thumbnailName: null,
    });
    setFacebookContent({
      enabled: true,
      pageId: platforms.facebook.accountId || null,
      pageName: platforms.facebook.accountHandle,
      title: '',
      caption: '',
      hashtags: [],
      publishingType: 'video',
      coverImageName: null,
    });
    setInstagramContent({
      enabled: false,
      accountId: platforms.instagram.accountId || platforms.instagram.accountHandle,
      accountHandle: platforms.instagram.accountHandle,
      caption: '',
      hashtags: [],
      shareToFeed: true,
      coverImageName: null,
    });
    const def = getDefaultScheduleInputs(DEFAULT_SCHEDULE_TIMEZONE, 60);
    setScheduleEnabled(false);
    setScheduleDate(def.date);
    setScheduleTime(def.time);
    setScheduleTimezone(DEFAULT_SCHEDULE_TIMEZONE);
    setScheduleTargets({youtube: true, facebook: true, instagram: false});
    setActiveJob(null);
    setSecondaryJob(null);
    setValidationError(null);
    setThumbnailWarnings({});
    setDraftAutoSavedAtMs(null);
    setSessionIdempotencyKey(createUniqueIdempotencyKey('vid'));
    void clearUploadDraft(userId, 'video');
    onNotify('Draft cleared — ready for a new video upload');
  };

  const handleSubmit = async (mode: 'draft' | 'publish') => {
    if (isSubmitting) return;
    setValidationError(null);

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
      description:
        youtubeContent.description ||
        mergeDescriptionWithHashtags(commonDescription, flushedTags),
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
      caption:
        facebookContent.caption ||
        mergeDescriptionWithHashtags(commonDescription, flushedTags),
      hashtags: [],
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
        : buildInstagramCombinedCaption(commonTitle, commonDescription, flushedTags),
      hashtags: [],
      coverImageName: thumbnail?.reference.fileName ?? instagramContent.coverImageName ?? null,
      publishAt: scheduleEnabled && effectiveIgEnabled ? scheduledPublishAtIso : null,
      scheduleTimezone:
        scheduleEnabled && effectiveIgEnabled ? scheduleTimezone : null,
    };

    const effectiveVideoRef = video
      ? {
          ...video.reference,
          temporaryMediaUrl: null,
        }
      : draftVideoRef
        ? {
            ...draftVideoRef,
            temporaryMediaUrl: null,
          }
        : null;

    if (!effectiveVideoRef) {
      setValidationError('Select a video file from your device before continuing.');
      return;
    }

    if (mode === 'publish') {
      const check = validatePublishingClient({
        sourceType: 'video',
        video: effectiveVideoRef,
        platforms,
        youtubeContent: nextYoutube,
        facebookContent: nextFacebook,
        instagramContent: nextInstagram,
      });

      if (check.enabledPlatforms.length === 0) {
        setValidationError(
          'Enable at least one platform in Platform Preview & Edit and keep it checked under Schedule Publish.'
        );
        return;
      }

      if (check.enabledPlatforms.some((p) => !check.checks[p].valid)) {
        const firstErr =
          (nextInstagram.enabled && nextInstagram.publishAt
            ? check.checks.instagram.errors[0]
            : undefined) ||
          check.enabledPlatforms.flatMap((p) => check.checks[p].errors)[0];
        setValidationError(firstErr ?? 'Please fix validation errors before publishing.');
        return;
      }
    }

    const hasScheduledTarget = Boolean(
      (nextYoutube.enabled && nextYoutube.publishAt) ||
        (nextFacebook.enabled && nextFacebook.publishAt) ||
        (nextInstagram.enabled && nextInstagram.publishAt)
    );

    const submitIdempotencyKey = `${sessionIdempotencyKey}_${mode}`;
    setIsSubmitting(true);
    setActiveJob(null);
    setSecondaryJob(null);
    setYoutubeProgress(null);
    setFacebookProgress(null);
    setInstagramProgress(null);
    setThumbnailWarnings({});
    try {
      const result = await publishToSelectedPlatforms({
        userId,
        idempotencyKey: submitIdempotencyKey,
        mode,
        sourceType: 'video',
        videoFileReference: effectiveVideoRef,
        thumbnailReference: thumbnail?.reference ?? restoredThumbRef ?? initialDraft?.thumbnailReference ?? null,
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
      if (mode === 'publish') {
        suppressSaveRef.current = true;
        latestDraftRef.current = null;
        setDraftAutoSavedAtMs(null);
        void clearUploadDraft(userId, 'video');
      }
      setSessionIdempotencyKey(createUniqueIdempotencyKey('vid'));
      onNotify(
        mode === 'draft'
          ? 'Video draft saved to My Content'
          : hasScheduledTarget
            ? 'Publishing & schedule job submitted'
            : 'Multi-platform video publish job submitted'
      );
    } catch (error) {
      setSessionIdempotencyKey(createUniqueIdempotencyKey('vid'));
      setValidationError(
        error instanceof Error ? error.message : 'Unable to submit video publish job.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRetry = async (job: PublishingJobRecord, platform: PlatformId) => {
    const allowed = filterRetryablePlatforms(job, [platform], {
      allowInFlightOrPending: true,
    });
    if (allowed.length === 0) {
      onNotify(`${platform} has already succeeded and will not be republished.`);
      return;
    }

    setRetryingPlatform(platform);
    setRetryingJobId(job.jobId);
    setThumbnailWarnings((prev) => {
      const next = {...prev};
      delete next[platform];
      return next;
    });
    if (platform === 'youtube') setYoutubeProgress(null);
    if (platform === 'facebook') setFacebookProgress(null);
    if (platform === 'instagram') setInstagramProgress(null);

    try {
      const updated = await retryFailedPlatformsOnJob(job, allowed, platforms, {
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
      if (activeJob?.jobId === updated.jobId) {
        setActiveJob(updated);
      } else if (secondaryJob?.jobId === updated.jobId) {
        setSecondaryJob(updated);
      }
      onJobSaved(updated);
      onNotify(`Retried ${platform} upload`);
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : `Unable to retry ${platform} upload.`
      );
    } finally {
      setRetryingPlatform(null);
      setRetryingJobId(null);
    }
  };

  const handleRetryThumbnailOnly = async (
    job: PublishingJobRecord,
    platform: 'youtube' | 'facebook'
  ) => {
    setRetryingThumbnailPlatform(platform);
    try {
      const outcome = await retryPlatformThumbnailOnly({
        userId,
        job,
        platform,
        localThumbnailFile: thumbnail?.file,
      });
      if (activeJob?.jobId === outcome.job.jobId) {
        setActiveJob(outcome.job);
      } else if (secondaryJob?.jobId === outcome.job.jobId) {
        setSecondaryJob(outcome.job);
      }
      onJobSaved(outcome.job);
      onNotify(
        outcome.uploaded
          ? `Thumbnail applied to ${platform === 'youtube' ? 'YouTube' : 'Facebook'} without re-uploading video`
          : outcome.warningMessage || `Thumbnail retry failed on ${platform}`
      );
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : `Unable to retry ${platform} thumbnail.`
      );
    } finally {
      setRetryingThumbnailPlatform(null);
    }
  };

  return (
    <UploadStudioForm
      modeType="video"
      userId={userId}
      platforms={platforms}
      video={video}
      thumbnail={thumbnail}
      missingDeviceMediaNotice={missingDeviceMediaNotice}
      onVideoSelected={(next) => {
        markDraftEdited();
        setVideo(next);
        setRestoredVideoRef(next?.reference ?? null);
        setActiveJob(null);
        setSecondaryJob(null);
        setYoutubeProgress(null);
        setFacebookProgress(null);
        setInstagramProgress(null);
        setThumbnailWarnings({});
        setValidationError(null);
        setSessionIdempotencyKey(createUniqueIdempotencyKey('vid'));
      }}
      onThumbnailSelected={(next) => {
        markDraftEdited();
        setThumbnail(next);
        setRestoredThumbRef(next?.reference ?? null);
      }}
      commonTitle={commonTitle}
      onCommonTitleChange={handleCommonTitleChange}
      commonDescription={commonDescription}
      onCommonDescriptionChange={handleCommonDescriptionChange}
      commonTags={commonTags}
      onCommonTagsChange={handleCommonTagsChange}
      pendingTagInput={pendingTagInput}
      onPendingTagInputChange={(next) => {
        markDraftEdited();
        setPendingTagInput(next);
      }}
      onCopyAll={handleCopyAll}
      onResetCommon={handleResetCommon}
      manualEdits={manualEdits}
      youtube={youtubeContent}
      facebook={facebookContent}
      instagram={instagramContent}
      onYouTubeChange={(next, editedField) => {
        markDraftEdited();
        if (editedField === 'title') {
          setManualEdits((prev) => ({...prev, youtubeTitle: true}));
        } else if (editedField === 'description') {
          setManualEdits((prev) => ({...prev, youtubeDescription: true}));
        } else if (editedField === 'tags') {
          setManualEdits((prev) => ({...prev, youtubeTags: true}));
        }
        setYoutubeContent(next);
      }}
      onFacebookChange={(next, editedField) => {
        markDraftEdited();
        if (editedField === 'title') {
          setManualEdits((prev) => ({...prev, facebookTitle: true}));
        } else if (editedField === 'caption') {
          setManualEdits((prev) => ({...prev, facebookCaption: true}));
        }
        setFacebookContent(next);
      }}
      onInstagramChange={(next, editedField) => {
        markDraftEdited();
        if (editedField === 'caption') {
          setManualEdits((prev) => ({...prev, instagramCaption: true}));
        }
        setInstagramContent(next);
      }}
      scheduleEnabled={scheduleEnabled}
      onScheduleEnabledChange={(next) => {
        markDraftEdited();
        setScheduleEnabled(next);
      }}
      scheduleDate={scheduleDate}
      scheduleTime={scheduleTime}
      scheduleTimezone={scheduleTimezone}
      onScheduleDateTimeChange={(date, time, tz) => {
        markDraftEdited();
        setScheduleDate(date);
        setScheduleTime(time);
        setScheduleTimezone(tz);
      }}
      scheduleTargets={scheduleTargets}
      onScheduleTargetChange={(platform, checked) => {
        markDraftEdited();
        setScheduleTargets((prev) => ({...prev, [platform]: checked}));
      }}
      isSubmitting={isSubmitting}
      validationError={validationError}
      onPublishAll={() => void handleSubmit('publish')}
      onSaveDraft={() => void handleSubmit('draft')}
      hasDraftContent={hasDraftContent && !initialDraft}
      draftAutoSavedAtMs={draftAutoSavedAtMs}
      onClearDraft={!initialDraft ? handleClearDraft : undefined}
      onNavigate={onNavigate}
      onOpenConnectFlow={onOpenConnectFlow}
      onNotify={onNotify}
      youtubeProgress={youtubeProgress}
      facebookProgress={facebookProgress}
      instagramProgress={instagramProgress}
      thumbnailWarnings={thumbnailWarnings}
      activeJob={activeJob}
      secondaryJob={secondaryJob}
      allJobs={publishingJobs}
      onRefreshJobs={onRefreshJobs}
      retryingPlatform={retryingPlatform}
      retryingJobId={retryingJobId}
      retryingThumbnailPlatform={retryingThumbnailPlatform}
      onRetryPlatform={handleRetry}
      onRetryThumbnailOnly={handleRetryThumbnailOnly}
    />
  );
}
