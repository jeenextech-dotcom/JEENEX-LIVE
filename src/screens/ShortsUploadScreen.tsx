import {useEffect, useState} from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Save,
  Send,
  ShieldAlert,
  UploadCloud,
} from 'lucide-react';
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
  const [quickTitle, setQuickTitle] = useState(
    initialDraft?.youtubeContent.title ?? ''
  );
  const [commonDescription, setCommonDescription] = useState(
    initialDraft?.instagramContent.caption ?? ''
  );
  const [quickHashtags, setQuickHashtags] = useState(
    initialDraft?.instagramContent.hashtags.join(' ') ?? '#Shorts #Reels #JeenexLive'
  );

  const [youtubeContent, setYoutubeContent] = useState<YouTubeContentPayload>(
    initialDraft?.youtubeContent ?? {
      enabled: true,
      channelId: platforms.youtube.accountId || platforms.youtube.accountHandle,
      channelName: platforms.youtube.accountHandle,
      title: '',
      description: '',
      hashtags: ['#Shorts', '#JeenexLive'],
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
      hashtags: ['#Reels', '#JeenexLive'],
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
      hashtags: ['#Reels', '#InstagramReels'],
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

  const syncQuickFields = (nextTitle: string, nextCaption: string, nextTagsStr: string) => {
    const parsedTags = nextTagsStr
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setYoutubeContent((prev) => ({
      ...prev,
      title: nextTitle || prev.title,
      description: nextCaption || prev.description,
      hashtags: parsedTags.length > 0 ? parsedTags : prev.hashtags,
    }));
    setFacebookContent((prev) => ({
      ...prev,
      title: nextTitle || prev.title,
      caption: nextCaption || prev.caption,
      hashtags: parsedTags.length > 0 ? parsedTags : prev.hashtags,
    }));
    setInstagramContent((prev) => ({
      ...prev,
      caption: nextCaption ? nextCaption.slice(0, 2200) : prev.caption,
      hashtags: parsedTags.length > 0 ? parsedTags : prev.hashtags,
    }));
  };

  const handleTogglePlatform = (id: PlatformId) => {
    if (id === 'youtube') {
      setYoutubeContent((prev) => ({...prev, enabled: !prev.enabled}));
    } else if (id === 'facebook') {
      setFacebookContent((prev) => ({...prev, enabled: !prev.enabled, publishingType: 'reel'}));
    } else {
      setInstagramContent((prev) => ({...prev, enabled: !prev.enabled}));
    }
  };

  const handleCopyCommonToAll = () => {
    const desc = commonDescription.trim();
    if (!desc) {
      onNotify('Enter a caption first');
      return;
    }
    syncQuickFields(quickTitle.trim(), desc, quickHashtags);
    onNotify('Synced caption and hashtags across YouTube Shorts, Facebook Reels & Instagram Reels');
  };

  const handleSubmit = async (mode: 'draft' | 'publish', forceAllThree = false) => {
    if (isSubmitting) return;
    setValidationError(null);

    if (!effectiveVideoRef) {
      setValidationError('Select a vertical Short / Reel clip before continuing.');
      return;
    }

    const parsedQuickTags = quickHashtags
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const nextYoutube: YouTubeContentPayload = {
      ...youtubeContent,
      enabled: forceAllThree ? true : youtubeContent.enabled,
      title: youtubeContent.title.trim() || quickTitle.trim(),
      description: youtubeContent.description.trim() || commonDescription.trim(),
      hashtags: youtubeContent.hashtags.length > 0 ? youtubeContent.hashtags : parsedQuickTags,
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
      title: facebookContent.title?.trim() || quickTitle.trim(),
      caption: facebookContent.caption.trim() || commonDescription.trim(),
      hashtags: facebookContent.hashtags.length > 0 ? facebookContent.hashtags : parsedQuickTags,
      publishingType: 'reel',
      coverImageName: thumbnail?.reference.fileName ?? facebookContent.coverImageName ?? null,
    };
    const nextInstagram: InstagramContentPayload = {
      ...instagramContent,
      enabled: forceAllThree ? true : instagramContent.enabled,
      caption: (instagramContent.caption.trim() || commonDescription.trim()).slice(0, 2200),
      hashtags: instagramContent.hashtags.length > 0 ? instagramContent.hashtags : parsedQuickTags,
      coverImageName: thumbnail?.reference.fileName ?? instagramContent.coverImageName ?? null,
    };

    if (forceAllThree) {
      setYoutubeContent(nextYoutube);
      setFacebookContent(nextFacebook);
      setInstagramContent(nextInstagram);
    }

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
        setValidationError('Select at least one destination platform.');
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
        setValidationError(firstErr ?? 'Clip does not meet platform Shorts/Reels requirements.');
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
      onNotify(`Retried ${platform} Reel upload`);
    } finally {
      setRetryingPlatform(null);
    }
  };

  const formatItems = (
    [
      {
        id: 'youtube' as PlatformId,
        shortLabel: 'YT Shorts',
        label: 'YouTube Shorts',
        rule: '≤180s · 9:16/1:1',
        desktopRule: 'Vertical/Square · ≤ 180s · MP4/MOV/WebM',
      },
      {
        id: 'facebook' as PlatformId,
        shortLabel: 'FB Reels',
        label: 'Facebook Reels',
        rule: '3–90s · 9:16',
        desktopRule: 'Vertical 9:16 · 3–90s · MP4/MOV',
      },
      {
        id: 'instagram' as PlatformId,
        shortLabel: 'IG Reels',
        label: 'Instagram Reels',
        rule: '3–90s · 9:16',
        desktopRule: 'Vertical 9:16 · 3–90s · MP4 / MOV',
      },
    ] as const
  ).map((item) => {
    const check = liveValidation.checks[item.id];
    const enabled =
      item.id === 'youtube'
        ? youtubeContent.enabled
        : item.id === 'facebook'
          ? facebookContent.enabled
          : instagramContent.enabled;
    const hasClipSelected = Boolean(effectiveVideoRef);
    const hasFormatWarning =
      hasClipSelected &&
      enabled &&
      !check.valid &&
      check.errors.some(
        (err) =>
          err.toLowerCase().includes('duration') ||
          err.toLowerCase().includes('aspect') ||
          err.toLowerCase().includes('format') ||
          err.toLowerCase().includes('size')
      );
    return {...item, check, enabled, hasClipSelected, hasFormatWarning};
  });

  const activeFormatWarnings = formatItems.filter(
    (item) => item.hasFormatWarning && item.check.errors[0]
  );

  return (
    <div className="space-y-3.5 sm:space-y-4">
      {/* Compact Format Switcher */}
      <div className="studio-glass flex items-center justify-between gap-3 rounded-2xl p-1.5 sm:px-3 sm:py-2">
        <div className="grid w-full grid-cols-2 gap-1 rounded-xl bg-[#040B1D]/85 p-1 sm:w-auto sm:min-w-[280px]">
          <button
            type="button"
            onClick={() => onNavigate('upload_video')}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold text-slate-300 hover:bg-white/10 hover:text-white whitespace-nowrap cursor-pointer"
          >
            <UploadCloud className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
            <span>Video</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('upload_shorts')}
            className="btn-studio-orange inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold whitespace-nowrap cursor-pointer"
          >
            <Clapperboard className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Shorts / Reels</span>
          </button>
        </div>
        <p className="hidden text-xs text-slate-400 sm:block">
          Vertical Shorts &amp; Reels specs verified automatically
        </p>
      </div>

      {/* Compact 3-Column Platform Format Strip */}
      <section className="space-y-2">
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {formatItems.map((item) => (
            <div
              key={item.id}
              className="studio-glass flex flex-col justify-between rounded-xl p-2.5 sm:p-3"
            >
              <div className="flex items-center justify-between gap-1">
                <p className="truncate font-display text-[11px] font-bold text-white sm:text-xs">
                  <span className="sm:hidden">{item.shortLabel}</span>
                  <span className="hidden sm:inline">{item.label}</span>
                </p>
                {!item.enabled ? (
                  <span className="shrink-0 text-[10px] font-semibold text-slate-400">Off</span>
                ) : !item.hasClipSelected ? (
                  <span className="shrink-0 text-[10px] font-semibold text-cyan-300">Ready</span>
                ) : item.hasFormatWarning ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-bold text-amber-300">
                    <AlertTriangle className="h-3 w-3" /> Check
                  </span>
                ) : (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-bold text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" /> OK
                  </span>
                )}
              </div>
              <p className="mt-1 truncate text-[10px] text-slate-400 sm:text-[11px]">
                <span className="sm:hidden">{item.rule}</span>
                <span className="hidden sm:inline">{item.desktopRule}</span>
              </p>
            </div>
          ))}
        </div>

        {activeFormatWarnings.length > 0 && (
          <div className="rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-[11px] font-medium text-amber-200 space-y-0.5">
            {activeFormatWarnings.map((item) => (
              <p key={item.id}>
                <strong className="font-bold">{item.label}:</strong> {item.check.errors[0]}
              </p>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 gap-3.5 sm:gap-4 lg:grid-cols-12 lg:gap-5">
        <div className="space-y-3 sm:space-y-3.5 lg:col-span-7">
          <VideoThumbnailPicker
            userId={userId}
            sourceType="short"
            video={video}
            thumbnail={thumbnail}
            missingDeviceMediaNotice={missingDeviceMediaNotice}
            onVideoSelected={setVideo}
            onThumbnailSelected={setThumbnail}
          />

          {/* Compact Quick Reel Title & Hashtags */}
          <div className="studio-glass rounded-2xl p-3.5 sm:p-4 space-y-2.5">
            <h3 className="font-display text-xs font-bold text-white sm:text-sm">
              Quick Reel Title &amp; Hashtags
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="short-quick-title"
                  className="block text-[11px] font-semibold text-slate-200"
                >
                  Title
                </label>
                <input
                  id="short-quick-title"
                  type="text"
                  maxLength={100}
                  value={quickTitle}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuickTitle(val);
                    syncQuickFields(val, commonDescription, quickHashtags);
                  }}
                  placeholder="Enter Shorts / Reels title"
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="short-quick-hashtags"
                  className="block text-[11px] font-semibold text-slate-200"
                >
                  Hashtags
                </label>
                <input
                  id="short-quick-hashtags"
                  type="text"
                  value={quickHashtags}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuickHashtags(val);
                    syncQuickFields(quickTitle, commonDescription, val);
                  }}
                  placeholder="#Shorts #Reels #JeenexLive"
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>
            </div>
          </div>

          <PlatformContentEditors
            platforms={platforms}
            commonDescription={commonDescription}
            onCommonDescriptionChange={(val) => {
              setCommonDescription(val);
              syncQuickFields(quickTitle, val, quickHashtags);
            }}
            onCopyCommonToAll={handleCopyCommonToAll}
            youtube={youtubeContent}
            facebook={facebookContent}
            instagram={instagramContent}
            onYouTubeChange={setYoutubeContent}
            onFacebookChange={setFacebookContent}
            onInstagramChange={setInstagramContent}
            isShortMode={true}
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
            title="Shorts & Reels Destinations"
            subtitle="One vertical clip formatted per platform"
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
                  : 'Publish to All Platforms'}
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
              Clips publish directly from your device via connected platform APIs.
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
                  aria-label="YouTube Shorts upload progress"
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
                  aria-label="Facebook Reels upload progress"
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
                View in Content &amp; History
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
