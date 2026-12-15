import {useEffect, useState} from 'react';
import {CheckCircle2, Radio, Save, Send, ShieldAlert} from 'lucide-react';
import {PlatformContentEditors} from '../components/PlatformContentEditors';
import {PlatformSelector} from '../components/PlatformSelector';
import {PublishStatusCard} from '../components/PublishStatusCard';
import {VideoThumbnailPicker} from '../components/VideoThumbnailPicker';
import type {FacebookUploadProgress} from '../services/facebookService';
import type {InstagramUploadProgress} from '../services/instagramService';
import {
  formatDurationLabel,
  formatFileSize,
  validatePublishingClient,
} from '../services/mediaValidationService';
import {
  publishToSelectedPlatforms,
  retryFailedPlatformsOnJob,
} from '../services/multiPlatformPublishService';
import type {YouTubeUploadProgress} from '../services/youtubeService';
import type {AppScreen, PlatformAccount, PlatformId} from '../types/app';
import type {
  CompletedLiveDraftContext,
  FacebookContentPayload,
  InstagramContentPayload,
  LocalThumbnailSelection,
  LocalVideoSelection,
  PublishingJobRecord,
  YouTubeContentPayload,
} from '../types/publishing';

interface LiveCompletedScreenProps {
  userId: string;
  context: CompletedLiveDraftContext;
  platforms: Record<PlatformId, PlatformAccount>;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onJobSaved: (job: PublishingJobRecord) => void;
  onSaveForLaterAndExit: () => void;
  onNavigate: (screen: AppScreen) => void;
  onNotify: (msg: string) => void;
}

export function LiveCompletedScreen({
  userId,
  context,
  platforms,
  onOpenConnectFlow,
  onJobSaved,
  onSaveForLaterAndExit,
  onNavigate,
  onNotify,
}: LiveCompletedScreenProps) {
  const [video, setVideo] = useState<LocalVideoSelection | null>(null);
  const [thumbnail, setThumbnail] = useState<LocalThumbnailSelection | null>(null);
  const [commonDescription, setCommonDescription] = useState(context.description);

  const [youtubeContent, setYoutubeContent] = useState<YouTubeContentPayload>({
    enabled: context.selectedPlatforms.youtube ?? true,
    channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
    channelName: platforms.youtube.accountHandle,
    title: context.title,
    description: context.description,
    hashtags: ['#JeenexLive', '#LiveReplay'],
    tags: ['jeenex live', 'live replay'],
    privacy: 'public',
    thumbnailName: null,
  });

  const [facebookContent, setFacebookContent] = useState<FacebookContentPayload>({
    enabled: context.selectedPlatforms.facebook ?? true,
    pageId: platforms.facebook.accountId || null,
    pageName: platforms.facebook.accountHandle,
    title: context.title,
    caption: context.description,
    hashtags: ['#JeenexLive'],
    publishingType: 'video',
    coverImageName: null,
  });

  const [instagramContent, setInstagramContent] = useState<InstagramContentPayload>({
    enabled: context.selectedPlatforms.instagram ?? false,
    accountId: platforms.instagram.accountId || platforms.instagram.accountHandle,
    accountHandle: platforms.instagram.accountHandle,
    caption: context.description,
    hashtags: ['#JeenexLive', '#Reels'],
    shareToFeed: true,
    coverImageName: null,
  });

  const [validationError, setValidationError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<PublishingJobRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [thumbnailWarning, setThumbnailWarning] = useState<string | null>(null);

  useEffect(() => {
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
    platforms.youtube.accountId,
    platforms.youtube.accountHandle,
    platforms.facebook.accountId,
    platforms.facebook.accountHandle,
    platforms.instagram.accountId,
    platforms.instagram.accountHandle,
  ]);

  const effectiveVideoRef = video
    ? {
        ...video.reference,
        temporaryMediaUrl: null,
      }
    : {
        fileName: `${context.title.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'live_recording'}.mp4`,
        mimeType: 'video/mp4',
        fileSizeBytes: 0,
        durationSeconds: Math.max(1, context.durationSeconds),
        width: 1920,
        height: 1080,
        aspectRatio: '16:9',
        storageProvider: 'local_device_reference' as const,
        temporaryMediaUrl: null,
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
      onNotify('Enter a common description first');
      return;
    }
    setYoutubeContent((prev) => ({...prev, description: desc}));
    setFacebookContent((prev) => ({...prev, caption: desc}));
    setInstagramContent((prev) => ({...prev, caption: desc.slice(0, 2200)}));
    onNotify('Copied common description to YouTube, Facebook, and Instagram');
  };

  const handleSubmit = async (mode: 'draft' | 'publish', forceAllThree = false) => {
    if (isSubmitting) return;
    setValidationError(null);

    const nextYoutube: YouTubeContentPayload = {
      ...youtubeContent,
      enabled: forceAllThree ? true : youtubeContent.enabled,
      thumbnailName: thumbnail?.reference.fileName ?? youtubeContent.thumbnailName ?? null,
    };
    const nextFacebook: FacebookContentPayload = {
      ...facebookContent,
      pageId: platforms.facebook.accountId || facebookContent.pageId || null,
      pageName: platforms.facebook.accountHandle || facebookContent.pageName,
      enabled: forceAllThree ? true : facebookContent.enabled,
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

    if (mode === 'publish' && !video) {
      setValidationError(
        'Select the recorded video file from your device before publishing to platforms (or choose Save as Draft for later).'
      );
      return;
    }

    if (mode === 'publish') {
      const check = validatePublishingClient({
        sourceType: 'live_recording',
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

      const blockingErrors = check.enabledPlatforms
        .flatMap((p) => check.checks[p].errors);
      if (blockingErrors.length > 0 && check.enabledPlatforms.every((p) => !check.checks[p].valid)) {
        setValidationError(blockingErrors[0] ?? 'Please fix validation errors before publishing.');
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
        idempotencyKey: `live_${context.sessionId}_${mode}`,
        mode,
        sourceType: 'live_recording',
        videoFileReference: effectiveVideoRef,
        thumbnailReference: thumbnail?.reference ?? null,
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
          ? 'Live recording draft saved to My Content'
          : 'Live recording publish job submitted'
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
      onNotify(`Retried ${platform} publishing`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* LIVE COMPLETED Banner */}
      <section className="rounded-3xl bg-[#0A1E4D] p-6 text-white shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FF6A00] text-white shrink-0">
              <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E53935] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider">
                <Radio className="h-3 w-3" aria-hidden="true" />
                LIVE COMPLETED
              </span>
              <h2 className="mt-2 font-display text-xl font-bold sm:text-2xl">
                {context.title}
              </h2>
              <p className="mt-1 text-xs text-slate-200 tabular-nums">
                Recorded Duration: {formatDurationLabel(context.durationSeconds)} · Peak{' '}
                {context.sampleStats.views} viewers · {context.sampleStats.likes} likes
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSaveForLaterAndExit}
            className="h-11 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
          >
            Back to History
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <VideoThumbnailPicker
            userId={userId}
            sourceType="live_recording"
            video={video}
            thumbnail={thumbnail}
            onVideoSelected={setVideo}
            onThumbnailSelected={setThumbnail}
          />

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
            title="Post-Live Destinations"
            subtitle="Publish your recording to YouTube, Facebook Page, and Instagram"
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
                Save as Draft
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
                  aria-label="YouTube recording upload progress"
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
                  aria-label="Facebook recording upload progress"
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
                  aria-label="Instagram recording upload progress"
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
                View in My Content &amp; Publishing History
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
