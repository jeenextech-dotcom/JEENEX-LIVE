import {useEffect, useState} from 'react';
import {Clapperboard, Save, Send, ShieldAlert, UploadCloud} from 'lucide-react';
import {PlatformContentEditors} from '../components/PlatformContentEditors';
import {PlatformSelector} from '../components/PlatformSelector';
import {PublishStatusCard} from '../components/PublishStatusCard';
import {VideoThumbnailPicker} from '../components/VideoThumbnailPicker';
import {
  createFileFromDeviceMediaRecord,
  getDeviceMediaRecord,
} from '../services/deviceMediaStorage';
import {
  formatFileSize,
  validatePublishingClient,
} from '../services/mediaValidationService';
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

interface VideoUploadScreenProps {
  userId: string;
  platforms: Record<PlatformId, PlatformAccount>;
  initialDraft?: PublishingJobRecord | null;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onJobSaved: (job: PublishingJobRecord) => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

export function VideoUploadScreen({
  userId,
  platforms,
  initialDraft = null,
  onOpenConnectFlow,
  onJobSaved,
  onNavigate,
  onNotify,
}: VideoUploadScreenProps) {
  const [video, setVideo] = useState<LocalVideoSelection | null>(null);
  const [thumbnail, setThumbnail] = useState<LocalThumbnailSelection | null>(null);
  const [videoTitle, setVideoTitle] = useState(
    initialDraft?.youtubeContent.title ?? ''
  );
  const [commonDescription, setCommonDescription] = useState(
    initialDraft?.youtubeContent.description ?? ''
  );

  const [youtubeContent, setYoutubeContent] = useState<YouTubeContentPayload>(
    initialDraft?.youtubeContent ?? {
      enabled: true,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
      title: '',
      description: '',
      hashtags: ['#JeenexLive'],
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
      hashtags: ['#JeenexLive'],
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
      hashtags: ['#Reels', '#JeenexLive'],
      shareToFeed: true,
      coverImageName: null,
    }
  );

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
    () => `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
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
          `Saved draft video (${initialDraft?.videoFileReference.fileName ?? 'video'}) was not found in this browser's IndexedDB storage. Re-select it from your device before publishing.`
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

  const syncTitle = (nextTitle: string) => {
    setVideoTitle(nextTitle);
    setYoutubeContent((prev) => ({
      ...prev,
      title: prev.title === videoTitle || !prev.title ? nextTitle : prev.title,
    }));
    setFacebookContent((prev) => ({
      ...prev,
      title: prev.title === videoTitle || !prev.title ? nextTitle : prev.title,
    }));
  };

  const handleTogglePlatform = (id: PlatformId) => {
    if (id === 'youtube') {
      setYoutubeContent((prev) => ({...prev, enabled: !prev.enabled}));
    } else if (id === 'facebook') {
      setFacebookContent((prev) => ({...prev, enabled: !prev.enabled}));
    } else {
      setInstagramContent((prev) => ({...prev, enabled: !prev.enabled}));
    }
  };

  const handleCopyCommonToAll = () => {
    const desc = commonDescription.trim();
    if (!desc) {
      onNotify('Write a common description first');
      return;
    }
    setYoutubeContent((prev) => ({...prev, description: desc}));
    setFacebookContent((prev) => ({...prev, caption: desc}));
    setInstagramContent((prev) => ({...prev, caption: desc.slice(0, 2200)}));
    onNotify('Copied common description to all enabled platform editors');
  };

  const handleSubmit = async (mode: 'draft' | 'publish', forceAllThree = false) => {
    if (isSubmitting) return;
    setValidationError(null);

    const nextYoutube: YouTubeContentPayload = {
      ...youtubeContent,
      enabled: forceAllThree ? true : youtubeContent.enabled,
      title: youtubeContent.title.trim() || videoTitle.trim(),
      thumbnailName: thumbnail?.reference.fileName ?? youtubeContent.thumbnailName ?? null,
    };
    const nextFacebook: FacebookContentPayload = {
      ...facebookContent,
      enabled: forceAllThree ? true : facebookContent.enabled,
      pageId: platforms.facebook.accountId || facebookContent.pageId || null,
      pageName:
        platforms.facebook.accountId
          ? platforms.facebook.accountHandle
          : facebookContent.pageName,
      title: facebookContent.title?.trim() || videoTitle.trim(),
      coverImageName: thumbnail?.reference.fileName ?? facebookContent.coverImageName ?? null,
    };
    const nextInstagram: InstagramContentPayload = {
      ...instagramContent,
      enabled: forceAllThree ? true : instagramContent.enabled,
      coverImageName: thumbnail?.reference.fileName ?? instagramContent.coverImageName ?? null,
    };

    if (forceAllThree) {
      setYoutubeContent(nextYoutube);
      setFacebookContent(nextFacebook);
      setInstagramContent(nextInstagram);
    }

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
        setValidationError('Enable at least one destination platform.');
        return;
      }

      if (
        check.enabledPlatforms.every((p) => !check.checks[p].valid) ||
        (nextInstagram.enabled && nextInstagram.publishAt && !check.checks.instagram.valid)
      ) {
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

    setIsSubmitting(true);
    setSecondaryJob(null);
    setYoutubeProgress(null);
    setFacebookProgress(null);
    setInstagramProgress(null);
    setThumbnailWarnings({});
    try {
      const result = await publishToSelectedPlatforms({
        userId,
        idempotencyKey: `${sessionIdempotencyKey}_${mode}_${forceAllThree ? 'all' : 'sel'}`,
        mode,
        sourceType: 'video',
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
          ? 'Video draft saved to My Content'
          : hasScheduledTarget
            ? 'Publishing & schedule job submitted'
            : 'Multi-platform video publish job submitted'
      );
    } catch (error) {
      setSessionIdempotencyKey(
        `vid_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      );
      setValidationError(
        error instanceof Error ? error.message : 'Unable to submit video publish job.'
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
    if (platform === 'youtube') {
      setYoutubeProgress(null);
    }
    if (platform === 'facebook') {
      setFacebookProgress(null);
    }
    if (platform === 'instagram') {
      setInstagramProgress(null);
    }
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
      onNotify(`Retried ${platform} upload`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  return (
    <div className="space-y-3.5 sm:space-y-4">
      {/* Compact Format Switcher */}
      <div className="studio-glass flex items-center justify-between gap-3 rounded-2xl p-1.5 sm:px-3 sm:py-2">
        <div className="grid w-full grid-cols-2 gap-1 rounded-xl bg-[#040B1D]/85 p-1 sm:w-auto sm:min-w-[280px]">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="btn-studio-orange inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <UploadCloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Video</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold text-slate-300 hover:bg-white/10 hover:text-white whitespace-nowrap cursor-pointer"
          >
            <Clapperboard className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
            <span>Shorts / Reels</span>
          </button>
        </div>
        <p className="hidden text-xs text-slate-400 sm:block">
          Direct multi-platform upload from your device
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:gap-4 lg:grid-cols-12 lg:gap-5">
        <div className="space-y-3 sm:space-y-3.5 lg:col-span-7">
          <VideoThumbnailPicker
            userId={userId}
            sourceType="video"
            video={video}
            thumbnail={thumbnail}
            missingDeviceMediaNotice={missingDeviceMediaNotice}
            onVideoSelected={setVideo}
            onThumbnailSelected={setThumbnail}
          />

          <div className="studio-glass rounded-2xl p-3.5 sm:p-4 space-y-1.5">
            <label
              htmlFor="video-upload-title"
              className="block text-xs font-bold text-white"
            >
              Video Title *
            </label>
            <input
              id="video-upload-title"
              type="text"
              maxLength={100}
              value={videoTitle}
              onChange={(e) => syncTitle(e.target.value)}
              placeholder="Enter main video title (syncs to YouTube & Facebook)"
              className="studio-input h-10 w-full rounded-xl px-3 text-sm"
            />
          </div>

          <PlatformContentEditors
            platforms={platforms}
            commonDescription={commonDescription}
            onCommonDescriptionChange={setCommonDescription}
            onCopyCommonToAll={handleCopyCommonToAll}
            youtube={youtubeContent}
            facebook={facebookContent}
            instagram={instagramContent}
            onYouTubeChange={setYoutubeContent}
            onFacebookChange={setFacebookContent}
            onInstagramChange={setInstagramContent}
          />
        </div>

        <div className="space-y-3 sm:space-y-3.5 lg:col-span-5">
          <PlatformSelector
            platforms={platforms}
            selected={{
              youtube: youtubeContent.enabled,
              facebook: facebookContent.enabled,
              instagram: instagramContent.enabled,
            }}
            onToggle={handleTogglePlatform}
            onOpenConnectFlow={onOpenConnectFlow}
          />

          {validationError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-rose-400/40 bg-rose-500/15 p-3 text-xs font-medium text-rose-200"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="studio-glass rounded-2xl p-3.5 sm:p-4 space-y-2.5">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleSubmit('publish', true)}
              className="btn-studio-orange flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold disabled:opacity-60 cursor-pointer"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {isSubmitting
                ? 'Submitting...'
                : youtubeContent.publishAt ||
                    facebookContent.publishAt ||
                    instagramContent.publishAt
                  ? 'Publish / Schedule All'
                  : 'Publish to All Connected'}
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('publish', false)}
                className="btn-studio-blue h-10 rounded-xl px-3 text-xs font-bold disabled:opacity-60 cursor-pointer"
              >
                {youtubeContent.publishAt ||
                facebookContent.publishAt ||
                instagramContent.publishAt
                  ? 'Submit Selected'
                  : 'Publish Selected'}
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('draft', false)}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-bold text-slate-200 hover:bg-white/10 hover:text-white disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Draft
              </button>
            </div>

            <p className="text-[11px] text-slate-400">
              Uploads stream directly from your device to connected platforms.
            </p>
          </div>

          {youtubeProgress &&
            youtubeProgress.phase !== 'completed' &&
            youtubeProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl border-[#FF6A00]/35 p-3 space-y-1.5">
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
                  aria-label="YouTube video upload progress"
                  className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {facebookProgress &&
            facebookProgress.phase !== 'completed' &&
            facebookProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl border-cyan-400/35 p-3 space-y-1.5">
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
                  aria-label="Facebook Page video upload progress"
                  className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {instagramProgress &&
            instagramProgress.phase !== 'completed' &&
            instagramProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl border-pink-400/35 p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-white tabular-nums">
                  <span>{instagramProgress.stageLabel}: {instagramProgress.message}</span>
                  <span className="text-cyan-300">
                    {instagramProgress.percent}% ({formatFileSize(instagramProgress.bytesUploaded)} /{' '}
                    {formatFileSize(instagramProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={instagramProgress.percent}
                  max={100}
                  aria-label="Instagram Reels automatic upload progress"
                  className="h-2 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-white/10 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {Object.keys(thumbnailWarnings).length > 0 && (
            <div
              role="status"
              className="rounded-2xl border border-amber-400/35 bg-amber-500/15 p-3 text-xs font-medium text-amber-200 space-y-1"
            >
              {(['youtube', 'facebook', 'instagram'] as PlatformId[]).map((platform) =>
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
                onRetryPlatform={handleRetry}
              />
              {secondaryJob && (
                <PublishStatusCard
                  job={secondaryJob}
                  retryingPlatform={retryingPlatform}
                  onRetryPlatform={handleRetry}
                />
              )}
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="h-10 w-full rounded-xl border border-cyan-400/30 bg-[#071330]/80 text-xs font-bold text-cyan-200 hover:bg-white/10 cursor-pointer"
              >
                Open Content &amp; History
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
