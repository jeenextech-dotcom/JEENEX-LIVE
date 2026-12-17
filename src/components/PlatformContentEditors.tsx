import {useState} from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
} from 'lucide-react';
import {validateTemporaryMediaUrlClient} from '../services/mediaValidationService';
import {
  validateInstagramScheduleMediaUrlViaBackend,
  type ValidateMediaUrlResult,
} from '../services/publishingApiService';
import type {PlatformAccount, PlatformId} from '../types/app';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  YouTubeContentPayload,
} from '../types/publishing';
import {
  DEFAULT_SCHEDULE_TIMEZONE,
  getDefaultScheduleInputs,
  localDateTimeToUtcIso,
  SUPPORTED_TIMEZONES,
  utcIsoToLocalInputs,
  validateScheduledPublishTime,
} from '../utils/scheduleTimezone';
import {PlatformIcon} from './BrandLogo';

interface PlatformContentEditorsProps {
  platforms: Record<PlatformId, PlatformAccount>;
  commonDescription: string;
  onCommonDescriptionChange: (value: string) => void;
  onCopyCommonToAll: () => void;
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
  onYouTubeChange: (next: YouTubeContentPayload) => void;
  onFacebookChange: (next: FacebookContentPayload) => void;
  onInstagramChange: (next: InstagramContentPayload) => void;
  isShortMode?: boolean;
}

function parseCommaOrSpaceList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function PlatformContentEditors({
  platforms,
  commonDescription,
  onCommonDescriptionChange,
  onCopyCommonToAll,
  youtube,
  facebook,
  instagram,
  onYouTubeChange,
  onFacebookChange,
  onInstagramChange,
  isShortMode = false,
}: PlatformContentEditorsProps) {
  const [openSection, setOpenSection] = useState<Record<PlatformId, boolean>>({
    youtube: true,
    facebook: false,
    instagram: false,
  });

  const toggleSection = (id: PlatformId) => {
    setOpenSection((prev) => ({...prev, [id]: !prev[id]}));
  };

  const ytScheduleTz = youtube.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE;
  const ytScheduleInputs = (() => {
    if (youtube.publishAt) {
      try {
        return utcIsoToLocalInputs(youtube.publishAt, ytScheduleTz);
      } catch {
        // fallback below
      }
    }
    const def = getDefaultScheduleInputs(ytScheduleTz, 60);
    return {date: def.date, time: def.time};
  })();
  const ytScheduleValidation = youtube.publishAt
    ? validateScheduledPublishTime(youtube.publishAt, {hasYouTube: true})
    : null;

  const updateYouTubeScheduleInputs = (
    nextDate: string,
    nextTime: string,
    nextTz: string
  ) => {
    try {
      const iso = localDateTimeToUtcIso(nextDate, nextTime, nextTz);
      onYouTubeChange({
        ...youtube,
        publishAt: iso,
        scheduleTimezone: nextTz,
      });
    } catch {
      onYouTubeChange({
        ...youtube,
        scheduleTimezone: nextTz,
      });
    }
  };

  const fbScheduleTz = facebook.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE;
  const fbScheduleInputs = (() => {
    if (facebook.publishAt) {
      try {
        return utcIsoToLocalInputs(facebook.publishAt, fbScheduleTz);
      } catch {
        // fallback below
      }
    }
    const def = getDefaultScheduleInputs(fbScheduleTz, 60);
    return {date: def.date, time: def.time};
  })();
  const fbScheduleValidation = facebook.publishAt
    ? validateScheduledPublishTime(facebook.publishAt, {hasFacebook: true})
    : null;

  const updateFacebookScheduleInputs = (
    nextDate: string,
    nextTime: string,
    nextTz: string
  ) => {
    try {
      const iso = localDateTimeToUtcIso(nextDate, nextTime, nextTz);
      onFacebookChange({
        ...facebook,
        publishAt: iso,
        scheduleTimezone: nextTz,
      });
    } catch {
      onFacebookChange({
        ...facebook,
        scheduleTimezone: nextTz,
      });
    }
  };

  const igScheduleTz = instagram.scheduleTimezone || DEFAULT_SCHEDULE_TIMEZONE;
  const igScheduleInputs = (() => {
    if (instagram.publishAt) {
      try {
        return utcIsoToLocalInputs(instagram.publishAt, igScheduleTz);
      } catch {
        // fallback below
      }
    }
    const def = getDefaultScheduleInputs(igScheduleTz, 60);
    return {date: def.date, time: def.time};
  })();
  const igScheduleValidation = instagram.publishAt
    ? validateScheduledPublishTime(instagram.publishAt, {hasInstagram: true})
    : null;
  const igScheduleMode: 'auto' | 'reminder' =
    instagram.scheduleFallback ?? 'auto';
  const igClientUrlCheck =
    instagram.publishAt &&
    igScheduleMode === 'auto' &&
    instagram.temporaryMediaUrl?.trim()
      ? validateTemporaryMediaUrlClient(instagram.temporaryMediaUrl)
      : null;

  const [isVerifyingIgUrl, setIsVerifyingIgUrl] = useState(false);
  const [igUrlVerifyResult, setIgUrlVerifyResult] =
    useState<ValidateMediaUrlResult | null>(null);
  const [igUrlVerifyError, setIgUrlVerifyError] = useState<string | null>(null);

  const updateInstagramScheduleInputs = (
    nextDate: string,
    nextTime: string,
    nextTz: string
  ) => {
    try {
      const iso = localDateTimeToUtcIso(nextDate, nextTime, nextTz);
      onInstagramChange({
        ...instagram,
        publishAt: iso,
        scheduleTimezone: nextTz,
        scheduleFallback: igScheduleMode,
      });
    } catch {
      onInstagramChange({
        ...instagram,
        scheduleTimezone: nextTz,
        scheduleFallback: igScheduleMode,
      });
    }
  };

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
        instagram.publishAt ?? undefined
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

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* Common Description Helper */}
      <div className="studio-glass rounded-2xl p-3.5 sm:p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-xs font-bold text-white sm:text-sm">
            Common Description
          </h3>
          <button
            type="button"
            onClick={onCopyCommonToAll}
            className="btn-studio-blue inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold cursor-pointer"
          >
            <Copy className="h-3 w-3" aria-hidden="true" />
            Copy to All
          </button>
        </div>
        <textarea
          rows={2}
          value={commonDescription}
          onChange={(e) => onCommonDescriptionChange(e.target.value)}
          placeholder="Optional base description or caption to copy across selected platforms..."
          className="studio-input w-full rounded-xl p-2.5 text-sm"
        />
      </div>

      {/* 1. YouTube Details */}
      <section className="studio-glass overflow-hidden rounded-2xl">
        <button
          type="button"
          onClick={() => toggleSection('youtube')}
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-white/5 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="youtube" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-white sm:text-sm">
                YouTube Details
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {youtube.enabled
                  ? `${youtube.channelName || platforms.youtube.accountHandle} · ${youtube.privacy}`
                  : 'Disabled for this upload'}
              </p>
            </div>
          </div>
          {openSection.youtube ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {openSection.youtube && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  YouTube Title *
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={youtube.title}
                  onChange={(e) => onYouTubeChange({...youtube, title: e.target.value})}
                  placeholder="Enter YouTube title"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Privacy Visibility
                </label>
                <select
                  value={youtube.privacy}
                  onChange={(e) =>
                    onYouTubeChange({
                      ...youtube,
                      privacy: e.target.value as 'public' | 'private' | 'unlisted',
                    })
                  }
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm cursor-pointer"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-200">
                YouTube Description
              </label>
              <textarea
                rows={2}
                maxLength={5000}
                value={youtube.description}
                onChange={(e) =>
                  onYouTubeChange({...youtube, description: e.target.value})
                }
                placeholder="YouTube video or Short description..."
                className="studio-input mt-1 w-full rounded-lg p-2.5 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Hashtags
                </label>
                <input
                  type="text"
                  value={youtube.hashtags.join(' ')}
                  onChange={(e) =>
                    onYouTubeChange({
                      ...youtube,
                      hashtags: parseCommaOrSpaceList(e.target.value),
                    })
                  }
                  placeholder="#JeenexLive #Shorts"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Tags / Keywords
                </label>
                <input
                  type="text"
                  value={youtube.tags.join(', ')}
                  onChange={(e) =>
                    onYouTubeChange({
                      ...youtube,
                      tags: e.target.value
                        .split(',')
                        .map((t) => t.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="creator studio, livestream"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>
            </div>

            {/* Optional YouTube Native Scheduling */}
            <div className="rounded-xl bg-[#040B1D]/70 p-2.5 sm:p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(youtube.publishAt)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const def = getDefaultScheduleInputs(ytScheduleTz, 60);
                        updateYouTubeScheduleInputs(def.date, def.time, def.timeZone);
                      } else {
                        onYouTubeChange({
                          ...youtube,
                          publishAt: null,
                        });
                      }
                    }}
                    className="h-4 w-4 accent-[#FF6A00]"
                  />
                  <CalendarClock className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  Schedule YouTube Publish Date &amp; Time
                </label>
                <span className="text-[11px] text-slate-400">
                  {youtube.publishAt ? 'Scheduled (Private until publish time)' : 'Publish immediately'}
                </span>
              </div>

              {youtube.publishAt && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Date
                      </label>
                      <input
                        type="date"
                        value={ytScheduleInputs.date}
                        onChange={(e) =>
                          updateYouTubeScheduleInputs(
                            e.target.value,
                            ytScheduleInputs.time,
                            ytScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time
                      </label>
                      <input
                        type="time"
                        value={ytScheduleInputs.time}
                        onChange={(e) =>
                          updateYouTubeScheduleInputs(
                            ytScheduleInputs.date,
                            e.target.value,
                            ytScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time Zone
                      </label>
                      <select
                        value={ytScheduleTz}
                        onChange={(e) =>
                          updateYouTubeScheduleInputs(
                            ytScheduleInputs.date,
                            ytScheduleInputs.time,
                            e.target.value
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs cursor-pointer"
                      >
                        {SUPPORTED_TIMEZONES.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {ytScheduleValidation && !ytScheduleValidation.valid ? (
                    <p className="text-[11px] font-semibold text-rose-300">
                      {ytScheduleValidation.errors[0]}
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      YouTube will keep this video Private and automatically publish it at the scheduled time.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 2. Facebook Details */}
      <section className="studio-glass overflow-hidden rounded-2xl">
        <button
          type="button"
          onClick={() => toggleSection('facebook')}
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-white/5 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="facebook" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-white sm:text-sm">
                Facebook Page Details
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {facebook.enabled
                  ? `${facebook.pageName || platforms.facebook.accountHandle} · ${
                      facebook.publishingType === 'reel' ? 'Facebook Reel' : 'Page Video'
                    }`
                  : 'Disabled for this upload'}
              </p>
            </div>
          </div>
          {openSection.facebook ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {openSection.facebook && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Facebook Video Title
                </label>
                <input
                  type="text"
                  maxLength={150}
                  value={facebook.title ?? ''}
                  onChange={(e) =>
                    onFacebookChange({...facebook, title: e.target.value})
                  }
                  placeholder="Optional Facebook title"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Facebook Format
                </label>
                <select
                  value={isShortMode ? 'reel' : facebook.publishingType}
                  disabled={isShortMode}
                  onChange={(e) =>
                    onFacebookChange({
                      ...facebook,
                      publishingType: e.target.value as 'video' | 'reel',
                    })
                  }
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm disabled:opacity-60 cursor-pointer"
                >
                  <option value="video">Facebook Page Video</option>
                  <option value="reel">Facebook Reel (3–90s vertical)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-200">
                Facebook Caption / Description
              </label>
              <textarea
                rows={2}
                value={facebook.caption}
                onChange={(e) =>
                  onFacebookChange({...facebook, caption: e.target.value})
                }
                placeholder="Write a Facebook Page post caption..."
                className="studio-input mt-1 w-full rounded-lg p-2.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-200">
                Facebook Hashtags
              </label>
              <input
                type="text"
                value={facebook.hashtags.join(' ')}
                onChange={(e) =>
                  onFacebookChange({
                    ...facebook,
                    hashtags: parseCommaOrSpaceList(e.target.value),
                  })
                }
                placeholder="#JeenexTech #LiveCreator"
                className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
              />
            </div>

            {/* Optional Facebook Page Native Scheduling */}
            <div className="rounded-xl bg-[#040B1D]/70 p-2.5 sm:p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(facebook.publishAt)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const def = getDefaultScheduleInputs(fbScheduleTz, 60);
                        updateFacebookScheduleInputs(def.date, def.time, def.timeZone);
                      } else {
                        onFacebookChange({
                          ...facebook,
                          publishAt: null,
                        });
                      }
                    }}
                    className="h-4 w-4 accent-[#FF6A00]"
                  />
                  <CalendarClock className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  Schedule Facebook Page Publish Date &amp; Time
                </label>
                <span className="text-[11px] text-slate-400">
                  {facebook.publishAt
                    ? 'Scheduled on Facebook Page'
                    : 'Publish immediately'}
                </span>
              </div>

              {facebook.publishAt && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Date
                      </label>
                      <input
                        type="date"
                        value={fbScheduleInputs.date}
                        onChange={(e) =>
                          updateFacebookScheduleInputs(
                            e.target.value,
                            fbScheduleInputs.time,
                            fbScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time
                      </label>
                      <input
                        type="time"
                        value={fbScheduleInputs.time}
                        onChange={(e) =>
                          updateFacebookScheduleInputs(
                            fbScheduleInputs.date,
                            e.target.value,
                            fbScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time Zone
                      </label>
                      <select
                        value={fbScheduleTz}
                        onChange={(e) =>
                          updateFacebookScheduleInputs(
                            fbScheduleInputs.date,
                            fbScheduleInputs.time,
                            e.target.value
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs cursor-pointer"
                      >
                        {SUPPORTED_TIMEZONES.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {fbScheduleValidation && !fbScheduleValidation.valid ? (
                    <p className="text-[11px] font-semibold text-rose-300">
                      {fbScheduleValidation.errors[0]}
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      Meta supports native Facebook Page Video &amp; Reels scheduling between 10 minutes and 29 days ahead.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* 3. Instagram Details */}
      <section className="studio-glass overflow-hidden rounded-2xl">
        <button
          type="button"
          onClick={() => toggleSection('instagram')}
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-white/5 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="instagram" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-white sm:text-sm">
                Instagram Details
              </p>
              <p className="truncate text-[11px] text-slate-400">
                {instagram.enabled
                  ? `${instagram.accountHandle || platforms.instagram.accountHandle} · ${
                      instagram.publishAt
                        ? igScheduleMode === 'reminder'
                          ? 'Scheduled Reminder'
                          : 'Scheduled Auto-Publish'
                        : 'Reel (3–90s vertical)'
                    }`
                  : 'Disabled for this upload'}
              </p>
            </div>
          </div>
          {openSection.instagram ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-slate-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          )}
        </button>

        {openSection.instagram && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-[11px] font-bold text-slate-200">
                  Instagram Reel Caption
                </label>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {instagram.caption.length} / 2200
                </span>
              </div>
              <textarea
                rows={2}
                maxLength={2200}
                value={instagram.caption}
                onChange={(e) =>
                  onInstagramChange({...instagram, caption: e.target.value})
                }
                placeholder="Write an Instagram Reel caption..."
                className="studio-input mt-1 w-full rounded-lg p-2.5 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-200">
                  Instagram Hashtags
                </label>
                <input
                  type="text"
                  value={instagram.hashtags.join(' ')}
                  onChange={(e) =>
                    onInstagramChange({
                      ...instagram,
                      hashtags: parseCommaOrSpaceList(e.target.value),
                    })
                  }
                  placeholder="#Reels #Creator"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-200 cursor-pointer">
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
                  Share Reel to Main Grid
                </label>
              </div>
            </div>

            {/* Optional Instagram Reel Scheduling (Background Scheduler or Reminder) */}
            <div className="rounded-xl bg-[#040B1D]/70 p-2.5 sm:p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(instagram.publishAt)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const def = getDefaultScheduleInputs(igScheduleTz, 60);
                        updateInstagramScheduleInputs(def.date, def.time, def.timeZone);
                      } else {
                        setIgUrlVerifyError(null);
                        setIgUrlVerifyResult(null);
                        onInstagramChange({
                          ...instagram,
                          publishAt: null,
                        });
                      }
                    }}
                    className="h-4 w-4 accent-[#FF6A00]"
                  />
                  <CalendarClock className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  Schedule Instagram Reel Date &amp; Time
                </label>
                <span className="text-[11px] text-slate-400">
                  {instagram.publishAt
                    ? igScheduleMode === 'reminder'
                      ? 'Scheduled Reminder'
                      : 'Auto-Publish Scheduled'
                    : 'Publish immediately'}
                </span>
              </div>

              {instagram.publishAt && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Date
                      </label>
                      <input
                        type="date"
                        value={igScheduleInputs.date}
                        onChange={(e) =>
                          updateInstagramScheduleInputs(
                            e.target.value,
                            igScheduleInputs.time,
                            igScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time
                      </label>
                      <input
                        type="time"
                        value={igScheduleInputs.time}
                        onChange={(e) =>
                          updateInstagramScheduleInputs(
                            igScheduleInputs.date,
                            e.target.value,
                            igScheduleTz
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Time Zone
                      </label>
                      <select
                        value={igScheduleTz}
                        onChange={(e) =>
                          updateInstagramScheduleInputs(
                            igScheduleInputs.date,
                            igScheduleInputs.time,
                            e.target.value
                          )
                        }
                        className="studio-input mt-1 h-9 w-full rounded-lg px-2.5 text-xs cursor-pointer"
                      >
                        {SUPPORTED_TIMEZONES.map((tz) => (
                          <option key={tz.value} value={tz.value}>
                            {tz.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Delivery Mode Toggle */}
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-300">
                      Instagram Schedule Delivery Mode
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#030714] p-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIgUrlVerifyError(null);
                          onInstagramChange({
                            ...instagram,
                            scheduleFallback: 'auto',
                          });
                        }}
                        className={`h-8 rounded-lg px-2 text-[11px] font-bold transition-colors cursor-pointer ${
                          igScheduleMode === 'auto'
                            ? 'bg-gradient-to-r from-[#FF6A00] to-[#FF8533] text-white'
                            : 'text-slate-300 hover:bg-white/5 hover:text-white'
                        }`}
                      >
                        Auto Publish
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIgUrlVerifyError(null);
                          setIgUrlVerifyResult(null);
                          onInstagramChange({
                            ...instagram,
                            scheduleFallback: 'reminder',
                          });
                        }}
                        className={`h-8 rounded-lg px-2 text-[11px] font-bold transition-colors cursor-pointer ${
                          igScheduleMode === 'reminder'
                            ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/40'
                            : 'text-slate-300 hover:bg-white/5 hover:text-white'
                        }`}
                      >
                        Scheduled Reminder
                      </button>
                    </div>
                  </div>

                  {igScheduleMode === 'auto' ? (
                    <div className="space-y-1.5">
                      <label className="block text-[11px] font-semibold text-slate-300">
                        Optional Public HTTPS MP4/MOV URL (uses selected device video if blank)
                      </label>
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
                          placeholder="Leave blank to schedule selected device file, or paste https://..."
                          className="studio-input h-9 flex-1 rounded-lg px-2.5 text-xs"
                        />
                        <button
                          type="button"
                          disabled={isVerifyingIgUrl}
                          onClick={() => void handleVerifyInstagramMediaUrl()}
                          className="btn-studio-blue inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-bold disabled:opacity-60 cursor-pointer"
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
                          <span>
                            Verified HTTPS Reel video
                            {igUrlVerifyResult.contentType
                              ? ` (${igUrlVerifyResult.contentType})`
                              : ''}
                            .
                            {igUrlVerifyResult.expiryWarning
                              ? ` Warning: ${igUrlVerifyResult.expiryWarning}`
                              : ''}
                          </span>
                        </p>
                      ) : igClientUrlCheck && !igClientUrlCheck.valid ? (
                        <p className="text-[11px] text-amber-200">
                          {igClientUrlCheck.reason} Leave blank to use your selected device video, or switch to &ldquo;Scheduled Reminder&rdquo;.
                        </p>
                      ) : (
                        <p className="text-[11px] text-slate-400">
                          Auto Publish stages your selected video &amp; cover and publishes at the scheduled IST/local time automatically. If the free server restarts and clears temporary storage, reopening JEENEX LIVE on this device re-stages and completes it automatically.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-cyan-200/90">
                      JEENEX LIVE saves this as a Scheduled Reminder in Content &amp; History so you can trigger one-tap Instagram publishing at your scheduled time.
                    </p>
                  )}

                  {igScheduleValidation && !igScheduleValidation.valid && (
                    <p className="text-[11px] font-semibold text-rose-300">
                      {igScheduleValidation.errors[0]}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
