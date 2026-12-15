import {useState} from 'react';
import {CalendarClock, ChevronDown, ChevronUp, Copy} from 'lucide-react';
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

  return (
    <div className="space-y-4">
      {/* Common Description Helper */}
      <div className="studio-glass rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-white">
              Optional Common Description
            </h3>
            <p className="text-xs text-slate-400">
              Write once and copy to all platforms, then customize each platform independently
            </p>
          </div>
          <button
            type="button"
            onClick={onCopyCommonToAll}
            className="btn-studio-blue inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold cursor-pointer"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy to All Platforms
          </button>
        </div>
        <textarea
          rows={2}
          value={commonDescription}
          onChange={(e) => onCommonDescriptionChange(e.target.value)}
          placeholder="Optional base description or caption to copy across YouTube, Facebook, and Instagram..."
          className="studio-input w-full rounded-xl p-3 text-sm"
        />
      </div>

      {/* 1. YouTube Details */}
      <section className="studio-glass overflow-hidden rounded-2xl">
        <button
          type="button"
          onClick={() => toggleSection('youtube')}
          className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left hover:bg-white/5 cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <PlatformIcon platform="youtube" size="sm" />
            <div>
              <p className="font-display text-sm font-bold text-white">
                YouTube Details
              </p>
              <p className="text-xs text-slate-400">
                {youtube.enabled
                  ? `${youtube.channelName || platforms.youtube.accountHandle} · ${youtube.privacy}`
                  : 'Disabled for this job'}
              </p>
            </div>
          </div>
          {openSection.youtube ? (
            <ChevronUp className="h-5 w-5 text-slate-400" />
          ) : (
            <ChevronDown className="h-5 w-5 text-slate-400" />
          )}
        </button>

        {openSection.youtube && (
          <div className="space-y-3.5 border-t border-white/10 px-5 py-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-200">
                  YouTube Title *
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={youtube.title}
                  onChange={(e) => onYouTubeChange({...youtube, title: e.target.value})}
                  placeholder="Enter YouTube title"
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-200">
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
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm cursor-pointer"
                >
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200">
                YouTube Description
              </label>
              <textarea
                rows={3}
                maxLength={5000}
                value={youtube.description}
                onChange={(e) =>
                  onYouTubeChange({...youtube, description: e.target.value})
                }
                placeholder="YouTube video or Short description..."
                className="studio-input mt-1 w-full rounded-xl p-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-200">
                  Hashtags (space or comma separated)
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
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-200">
                  Tags / Keywords (comma separated)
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
                  placeholder="creator studio, livestream, tutorial"
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>
            </div>

            {/* Optional YouTube Native Scheduling */}
            <div className="rounded-xl border border-white/10 bg-[#050D22]/80 p-3.5 space-y-3">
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
          className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left hover:bg-white/5 cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <PlatformIcon platform="facebook" size="sm" />
            <div>
              <p className="font-display text-sm font-bold text-white">
                Facebook Page Details
              </p>
              <p className="text-xs text-slate-400">
                {facebook.enabled
                  ? `${facebook.pageName || platforms.facebook.accountHandle} · ${
                      facebook.publishingType === 'reel' ? 'Facebook Reel' : 'Page Video'
                    }`
                  : 'Disabled for this job'}
              </p>
            </div>
          </div>
          {openSection.facebook ? (
            <ChevronUp className="h-5 w-5 text-slate-400" />
          ) : (
            <ChevronDown className="h-5 w-5 text-slate-400" />
          )}
        </button>

        {openSection.facebook && (
          <div className="space-y-3.5 border-t border-white/10 px-5 py-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-200">
                  Facebook Page Video Title
                </label>
                <input
                  type="text"
                  maxLength={150}
                  value={facebook.title ?? ''}
                  onChange={(e) =>
                    onFacebookChange({...facebook, title: e.target.value})
                  }
                  placeholder="Optional Facebook video title"
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-200">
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
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm disabled:opacity-60 cursor-pointer"
                >
                  <option value="video">Facebook Page Video</option>
                  <option value="reel">Facebook Reel (3–90s vertical)</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200">
                Facebook Caption / Description
              </label>
              <textarea
                rows={3}
                value={facebook.caption}
                onChange={(e) =>
                  onFacebookChange({...facebook, caption: e.target.value})
                }
                placeholder="Write a Facebook Page post caption..."
                className="studio-input mt-1 w-full rounded-xl p-3 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-200">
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
                className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
              />
            </div>

            {/* Optional Facebook Page Native Scheduling */}
            <div className="rounded-xl border border-white/10 bg-[#050D22]/80 p-3.5 space-y-3">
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
          className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left hover:bg-white/5 cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <PlatformIcon platform="instagram" size="sm" />
            <div>
              <p className="font-display text-sm font-bold text-white">
                Instagram Professional Details
              </p>
              <p className="text-xs text-slate-400">
                {instagram.enabled
                  ? `${instagram.accountHandle || platforms.instagram.accountHandle} · Reel (3–90s vertical)`
                  : 'Disabled for this job'}
              </p>
            </div>
          </div>
          {openSection.instagram ? (
            <ChevronUp className="h-5 w-5 text-slate-400" />
          ) : (
            <ChevronDown className="h-5 w-5 text-slate-400" />
          )}
        </button>

        {openSection.instagram && (
          <div className="space-y-3.5 border-t border-white/10 px-5 py-4">
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-bold text-slate-200">
                  Instagram Reel Caption
                </label>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {instagram.caption.length} / 2200
                </span>
              </div>
              <textarea
                rows={3}
                maxLength={2200}
                value={instagram.caption}
                onChange={(e) =>
                  onInstagramChange({...instagram, caption: e.target.value})
                }
                placeholder="Write an Instagram Reel caption..."
                className="studio-input mt-1 w-full rounded-xl p-3 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-bold text-slate-200">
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
                  className="studio-input mt-1 h-10 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2.5 text-xs font-semibold text-slate-200 cursor-pointer">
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
                  Share Reel to Main Instagram Profile Grid
                </label>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
