import {useEffect, useState} from 'react';
import {CheckCircle2, Film, Radio, Save, Send, ShieldAlert} from 'lucide-react';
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
import type {
  AppScreen,
  LocalRecordingItem,
  PlatformAccount,
  PlatformId,
} from '../types/app';
import type {
  CompletedLiveDraftContext,
  FacebookContentPayload,
  InstagramContentPayload,
  LocalThumbnailSelection,
  LocalVideoSelection,
  PublishingJobRecord,
  YouTubeContentPayload,
} from '../types/publishing';
import {
  createUniqueIdempotencyKey,
  filterRetryablePlatforms,
} from '../utils/publishingJobState';

interface LiveCompletedScreenProps {
  userId: string;
  context: CompletedLiveDraftContext;
  platforms: Record<PlatformId, PlatformAccount>;
  savedDualRecording?: LocalRecordingItem | null;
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
  savedDualRecording = null,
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
    hashtags: [],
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
    hashtags: [],
    publishingType: 'video',
    coverImageName: null,
  });

  const [instagramContent, setInstagramContent] = useState<InstagramContentPayload>({
    enabled: context.selectedPlatforms.instagram ?? false,
    accountId: platforms.instagram.accountId || platforms.instagram.accountHandle,
    accountHandle: platforms.instagram.accountHandle,
    caption: context.description,
    hashtags: [],
    shareToFeed: true,
    coverImageName: null,
  });

  const [validationError, setValidationError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<PublishingJobRecord | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [retryingPlatform, setRetryingPlatform] = useState<PlatformId | null>(null);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [youtubeProgress, setYoutubeProgress] = useState<YouTubeUploadProgress | null>(null);
  const [facebookProgress, setFacebookProgress] = useState<FacebookUploadProgress | null>(null);
  const [instagramProgress, setInstagramProgress] = useState<InstagramUploadProgress | null>(null);
  const [thumbnailWarnings, setThumbnailWarnings] = useState<
    Partial<Record<PlatformId, string>>
  >({});
  const [sessionIdempotencyKey, setSessionIdempotencyKey] = useState(() =>
    createUniqueIdempotencyKey(`live_${context.sessionId}`)
  );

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

    const submitIdempotencyKey = `${sessionIdempotencyKey}_${mode}`;
    setIsSubmitting(true);
    setActiveJob(null);
    setYoutubeProgress(null);
    setFacebookProgress(null);
    setInstagramProgress(null);
    setThumbnailWarnings({});
    try {
      const result = await publishToSelectedPlatforms({
        userId,
        idempotencyKey: submitIdempotencyKey,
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
          setThumbnailWarnings((prev) => ({...prev, youtube: warn}));
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: () => undefined,
        onInstagramProgress: setInstagramProgress,
        onInstagramThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, instagram: warn}));
          onNotify(warn);
        },
      });
      setActiveJob(result);
      onJobSaved(result);
      setSessionIdempotencyKey(createUniqueIdempotencyKey(`live_${context.sessionId}`));
      onNotify(
        mode === 'draft'
          ? 'Live recording draft saved to My Content'
          : 'Live recording publish job submitted'
      );
    } catch (error) {
      setSessionIdempotencyKey(createUniqueIdempotencyKey(`live_${context.sessionId}`));
      setValidationError(
        error instanceof Error ? error.message : 'Unable to submit live recording job.'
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
      const updated = await retryFailedPlatformsOnJob(job, allowed, platforms, {
        localVideoFile: video?.file,
        localThumbnailFile: thumbnail?.file,
        onYouTubeProgress: setYoutubeProgress,
        onYouTubeThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, youtube: warn}));
          onNotify(warn);
        },
        onFacebookProgress: setFacebookProgress,
        onFacebookThumbnailWarning: () => undefined,
        onInstagramProgress: setInstagramProgress,
        onInstagramThumbnailWarning: (warn) => {
          setThumbnailWarnings((prev) => ({...prev, instagram: warn}));
          onNotify(warn);
        },
      });
      if (activeJob?.jobId === updated.jobId) {
        setActiveJob(updated);
      }
      onJobSaved(updated);
      onNotify(`Retried ${platform} publishing`);
    } catch (error) {
      onNotify(
        error instanceof Error
          ? error.message
          : `Unable to retry ${platform} publishing.`
      );
    } finally {
      setRetryingPlatform(null);
      setRetryingJobId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* LIVE COMPLETED Banner */}
      <section className="studio-hero-banner rounded-3xl p-6 text-white">
        <img
          src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-22 mix-blend-screen"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shrink-0 shadow-[0_0_24px_rgba(255,106,0,0.52)]">
              <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E53935] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider shadow-[0_4px_12px_rgba(229,57,53,0.45)]">
                <Radio className="h-3 w-3" aria-hidden="true" />
                LIVE COMPLETED
              </span>
              <h2 className="mt-2 font-display text-xl font-bold sm:text-2xl">
                {context.title}
              </h2>
              <p className="mt-1 text-xs text-slate-300 font-mono tabular-nums">
                Recorded Duration: {formatDurationLabel(context.durationSeconds)} · Peak{' '}
                {context.sampleStats.views} viewers
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onSaveForLaterAndExit}
            className="h-11 rounded-xl border border-white/25 bg-white/10 px-4 text-xs font-bold text-white hover:bg-white/20 cursor-pointer"
          >
            Back to History
          </button>
        </div>

        {savedDualRecording && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/35 bg-emerald-500/15 px-4 py-3 text-xs">
            <div className="flex items-center gap-2.5 text-emerald-100">
              <Film className="h-4 w-4 text-emerald-300 shrink-0" aria-hidden="true" />
              <span>
                <strong className="text-white">Full 16:9 Recording Saved:</strong>{' '}
                {savedDualRecording.resolutionLabel} · {savedDualRecording.fps} FPS ·{' '}
                {formatFileSize(savedDualRecording.fileSizeBytes)} (saved locally in JEENEX LIVE, not auto-published)
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('recordings')}
              className="btn-studio-orange h-9 rounded-xl px-3.5 text-xs font-bold shrink-0 cursor-pointer"
            >
              Open Recordings (16:9)
            </button>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 lg:col-span-7">
          <VideoThumbnailPicker
            userId={userId}
            sourceType="live_recording"
            video={video}
            thumbnail={thumbnail}
            onVideoSelected={(next) => {
              setVideo(next);
              setActiveJob(null);
              setYoutubeProgress(null);
              setFacebookProgress(null);
              setInstagramProgress(null);
              setThumbnailWarnings({});
              setValidationError(null);
              setSessionIdempotencyKey(createUniqueIdempotencyKey(`live_${context.sessionId}`));
            }}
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
              className="flex items-start gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-semibold text-rose-700"
            >
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{validationError}</span>
            </div>
          )}

          <div className="studio-glass rounded-2xl p-5 space-y-3">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleSubmit('publish', true)}
              className="btn-studio-orange flex h-12 w-full items-center justify-center gap-2 rounded-xl px-5 text-sm font-bold disabled:opacity-60 cursor-pointer"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? 'Publishing...' : 'Publish Replay to All Platforms'}
            </button>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('publish', false)}
                className="btn-studio-navy h-11 rounded-xl px-4 text-xs font-bold disabled:opacity-60 cursor-pointer"
              >
                Publish Selected
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleSubmit('draft', false)}
                className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[#CBD5E1] bg-white px-4 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                Save as Draft
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-[#64748B]">
              Select your local replay recording file to upload directly to YouTube, Facebook Page, or Instagram Reels.
            </p>
          </div>

          {youtubeProgress &&
            youtubeProgress.phase !== 'completed' &&
            youtubeProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl border-[#FF6A00]/35 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-[#0A162E] tabular-nums">
                  <span>{youtubeProgress.message}</span>
                  <span className="text-[#FF6A00]">
                    {youtubeProgress.percent}% ({formatFileSize(youtubeProgress.bytesUploaded)} /{' '}
                    {formatFileSize(youtubeProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={youtubeProgress.percent}
                  max={100}
                  aria-label="YouTube recording upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-[#E2E8F0] [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {facebookProgress &&
            facebookProgress.phase !== 'completed' &&
            facebookProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-[#0A162E] tabular-nums">
                  <span>{facebookProgress.message}</span>
                  <span className="text-[#FF6A00]">
                    {facebookProgress.percent}% ({formatFileSize(facebookProgress.bytesUploaded)} /{' '}
                    {formatFileSize(facebookProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={facebookProgress.percent}
                  max={100}
                  aria-label="Facebook recording upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-[#E2E8F0] [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {instagramProgress &&
            instagramProgress.phase !== 'completed' &&
            instagramProgress.phase !== 'failed' && (
              <div className="studio-glass rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#0A162E] tabular-nums">
                  <span>{instagramProgress.stageLabel}: {instagramProgress.message}</span>
                  <span className="text-[#FF6A00]">
                    {instagramProgress.percent}% ({formatFileSize(instagramProgress.bytesUploaded)} /{' '}
                    {formatFileSize(instagramProgress.totalBytes)})
                  </span>
                </div>
                <progress
                  value={instagramProgress.percent}
                  max={100}
                  aria-label="Instagram recording upload progress"
                  className="h-2.5 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-[#E2E8F0] [&::-webkit-progress-value]:bg-[#FF6A00] [&::-moz-progress-bar]:bg-[#FF6A00]"
                />
              </div>
            )}

          {Object.entries(thumbnailWarnings).some(
            ([platform, msg]) => platform !== 'facebook' && Boolean(msg)
          ) && (
            <div
              role="status"
              className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 text-xs font-medium text-amber-900 space-y-1"
            >
              {(['youtube', 'instagram'] as PlatformId[]).map((platform) =>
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
            <div className="space-y-3">
              <PublishStatusCard
                job={activeJob}
                retryingPlatform={
                  retryingJobId === activeJob.jobId ? retryingPlatform : null
                }
                youtubeUploadProgress={youtubeProgress}
                facebookUploadProgress={facebookProgress}
                instagramUploadProgress={instagramProgress}
                onRetryPlatform={handleRetry}
              />
              <button
                type="button"
                onClick={() => onNavigate('content')}
                className="btn-studio-navy h-10 w-full rounded-xl text-xs font-bold cursor-pointer"
              >
                View in Content &amp; History
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
