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
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [thumbnailWarning, setThumbnailWarning] = useState<string | null>(null);
  const [missingDeviceMediaNotice, setMissingDeviceMediaNotice] = useState<string | null>(null);
  const [sessionIdempotencyKey] = useState(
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

      if (!check.checks.youtube.valid && !check.checks.facebook.valid && !check.checks.instagram.valid) {
        const firstErr =
          check.checks.youtube.errors[0] ||
          check.checks.facebook.errors[0] ||
          check.checks.instagram.errors[0];
        setValidationError(firstErr ?? 'Please fix validation errors before publishing.');
        return;
      }
    }

    setIsSubmitting(true);
    setYoutubeProgress(null);
    setFacebookProgress(null);
    setInstagramProgress(null);
    setThumbnailWarning(null);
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
          setThumbnailWarning(warn);
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: (warn) => {
          setThumbnailWarning(warn);
          onNotify(warn);
        },
        onInstagramProgress: setInstagramProgress,
      });
      setActiveJob(result);
      onJobSaved(result);
      onNotify(
        mode === 'draft'
          ? 'Video draft saved to My Content'
          : 'Multi-platform video publish job submitted'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRetry = async (job: PublishingJobRecord, platform: PlatformId) => {
    setRetryingPlatform(platform);
    if (platform === 'youtube') {
      setYoutubeProgress(null);
      setThumbnailWarning(null);
    }
    if (platform === 'facebook') {
      setFacebookProgress(null);
      setThumbnailWarning(null);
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
          setThumbnailWarning(warn);
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: (warn) => {
          setThumbnailWarning(warn);
          onNotify(warn);
        },
        onInstagramProgress: setInstagramProgress,
      });
      setActiveJob(updated);
      onJobSaved(updated);
      onNotify(`Retried ${platform} upload`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Format Switcher matching Screen 4 of mockup */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-xs">
        <div className="grid w-full grid-cols-2 gap-2 sm:w-auto">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white cursor-pointer"
          >
            <UploadCloud className="h-4 w-4" aria-hidden="true" />
            Video Upload (Long Video)
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-slate-100 px-4 text-xs font-bold text-[#0A1E4D] hover:bg-slate-200 cursor-pointer"
          >
            <Clapperboard className="h-4 w-4" aria-hidden="true" />
            Shorts / Reels (Up to 3 min)
          </button>
        </div>
        <p className="px-2 text-xs text-slate-500">
          Upload normal videos without starting a live stream
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <VideoThumbnailPicker
            userId={userId}
            sourceType="video"
            video={video}
            thumbnail={thumbnail}
            missingDeviceMediaNotice={missingDeviceMediaNotice}
            onVideoSelected={setVideo}
            onThumbnailSelected={setThumbnail}
          />

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
            <label
              htmlFor="video-upload-title"
              className="block text-xs font-bold text-[#0A1E4D]"
            >
              Video Title *
            </label>
            <input
              id="video-upload-title"
              type="text"
              maxLength={100}
              value={videoTitle}
              onChange={(e) => syncTitle(e.target.value)}
              placeholder="Enter main video title (auto-syncs to YouTube & Facebook)"
              className="h-11 w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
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

        <div className="space-y-5 lg:col-span-5">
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
              className="flex items-start gap-2.5 rounded-2xl border border-[#E53935]/30 bg-[#E53935]/10 p-4 text-xs font-medium text-[#B71C1C]"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleSubmit('publish', true)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-5 text-sm font-bold text-white shadow-sm hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              PUBLISH TO ALL THREE PLATFORMS
            </button>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('publish', false)}
                className="h-11 rounded-xl bg-[#0D47A1] px-4 text-xs font-bold text-white hover:bg-[#0A1E4D] disabled:opacity-60 cursor-pointer"
              >
                Publish Selected
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('draft', false)}
                className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-xs font-bold text-[#0A1E4D] hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save Draft
              </button>
            </div>

            <p
              role="note"
              className="rounded-xl border border-amber-400/50 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-[#9A3412]"
            >
              IMPORTANT: Your videos are stored in your device&apos;s browser storage, not on JEENEX LIVE servers. Keep your original files backed up. Clearing browser data may delete them.
            </p>
          </div>

          {youtubeProgress &&
            youtubeProgress.phase !== 'completed' &&
            youtubeProgress.phase !== 'failed' && (
              <div className="rounded-2xl border border-[#FF6A00]/30 bg-white p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-[#0A1E4D] tabular-nums">
                  <span>{youtubeProgress.message}</span>
                  <span>
                    {youtubeProgress.percent}% ({formatFileSize(youtubeProgress.bytesUploaded)} /{' '}
                    {formatFileSize(youtubeProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={youtubeProgress.percent}
                  max={100}
                  aria-label="YouTube video upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {facebookProgress &&
            facebookProgress.phase !== 'completed' &&
            facebookProgress.phase !== 'failed' && (
              <div className="rounded-2xl border border-[#0D47A1]/30 bg-white p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-[#0A1E4D] tabular-nums">
                  <span>{facebookProgress.message}</span>
                  <span>
                    {facebookProgress.percent}% ({formatFileSize(facebookProgress.bytesUploaded)} /{' '}
                    {formatFileSize(facebookProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={facebookProgress.percent}
                  max={100}
                  aria-label="Facebook Page video upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {instagramProgress &&
            instagramProgress.phase !== 'completed' &&
            instagramProgress.phase !== 'failed' && (
              <div className="rounded-2xl border border-[#0A1E4D]/30 bg-white p-4 shadow-xs space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#0A1E4D] tabular-nums">
                  <span>{instagramProgress.stageLabel}: {instagramProgress.message}</span>
                  <span>
                    {instagramProgress.percent}% ({formatFileSize(instagramProgress.bytesUploaded)} /{' '}
                    {formatFileSize(instagramProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={instagramProgress.percent}
                  max={100}
                  aria-label="Instagram Reels automatic upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {thumbnailWarning && (
            <div
              role="status"
              className="rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs font-medium text-amber-900"
            >
              {thumbnailWarning}
            </div>
          )}

          {activeJob && (
            <div className="space-y-3">
              <PublishStatusCard
                job={activeJob}
                retryingPlatform={retryingPlatform}
                youtubeUploadProgress={youtubeProgress}
                facebookUploadProgress={facebookProgress}
                instagramUploadProgress={instagramProgress}
                onRetryPlatform={handleRetry}
              />
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="h-10 w-full rounded-xl border border-slate-300 bg-white text-xs font-bold text-[#0D47A1] hover:bg-slate-50 cursor-pointer"
              >
                Open My Content &amp; History
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
