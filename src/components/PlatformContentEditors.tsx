import {useState} from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
} from 'lucide-react';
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

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* Common Description Helper */}
      <div className="studio-glass rounded-2xl p-3.5 sm:p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
            Common Description
          </h3>
          <button
            type="button"
            onClick={onCopyCommonToAll}
            className="btn-studio-navy inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold cursor-pointer"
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
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-slate-50 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="youtube" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
                YouTube Details
              </p>
              <p className="truncate text-[11px] text-[#64748B]">
                {youtube.enabled
                  ? `${youtube.channelName || platforms.youtube.accountHandle} · ${youtube.privacy}`
                  : 'Disabled for this upload'}
              </p>
            </div>
          </div>
          {openSection.youtube ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#64748B]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#64748B]" />
          )}
        </button>

        {openSection.youtube && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-[#0A162E]">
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
                <label className="block text-[11px] font-bold text-[#0A162E]">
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
              <label className="block text-[11px] font-bold text-[#0A162E]">
                YouTube Description
              </label>
              <textarea
                rows={2}
                maxLength={5000}
                value={youtube.description}
                onChange={(e) =>
                  onYouTubeChange({...youtube, description: e.target.value})
                }
                placeholder="YouTube video or Short description (include #hashtags here if needed)..."
                className="studio-input mt-1 w-full rounded-lg p-2.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-[#0A162E]">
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

            {/* Optional YouTube Native Scheduling */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 sm:p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-[#0A162E] cursor-pointer">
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
                  <CalendarClock className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                  Schedule YouTube Publish Date &amp; Time
                </label>
                <span className="text-[11px] text-[#64748B]">
                  {youtube.publishAt ? 'Scheduled (Private until publish time)' : 'Publish immediately'}
                </span>
              </div>

              {youtube.publishAt && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                    <p className="text-[11px] font-semibold text-rose-600">
                      {ytScheduleValidation.errors[0]}
                    </p>
                  ) : (
                    <p className="text-[11px] text-[#64748B]">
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
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-slate-50 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="facebook" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
                Facebook Page Details
              </p>
              <p className="truncate text-[11px] text-[#64748B]">
                {facebook.enabled
                  ? `${facebook.pageName || platforms.facebook.accountHandle} · ${
                      facebook.publishingType === 'reel' ? 'Facebook Reel' : 'Page Video'
                    }`
                  : 'Disabled for this upload'}
              </p>
            </div>
          </div>
          {openSection.facebook ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#64748B]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#64748B]" />
          )}
        </button>

        {openSection.facebook && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-[#0A162E]">
                  Facebook Title
                </label>
                <input
                  type="text"
                  maxLength={150}
                  value={facebook.title ?? ''}
                  onChange={(e) =>
                    onFacebookChange({...facebook, title: e.target.value})
                  }
                  placeholder="Enter Facebook title"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#0A162E]">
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

            {/* Optional Facebook Page Native Scheduling */}
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 sm:p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-[#0A162E] cursor-pointer">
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
                  <CalendarClock className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                  Schedule Facebook Page Publish Date &amp; Time
                </label>
                <span className="text-[11px] text-[#64748B]">
                  {facebook.publishAt
                    ? 'Scheduled on Facebook Page'
                    : 'Publish immediately'}
                </span>
              </div>

              {facebook.publishAt && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                    <p className="text-[11px] font-semibold text-rose-600">
                      {fbScheduleValidation.errors[0]}
                    </p>
                  ) : (
                    <p className="text-[11px] text-[#64748B]">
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
          className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-slate-50 sm:px-4 sm:py-3 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PlatformIcon platform="instagram" size="sm" />
            <div className="min-w-0">
              <p className="font-display text-xs font-bold text-[#0A162E] sm:text-sm">
                Instagram Details
              </p>
              <p className="truncate text-[11px] text-[#64748B]">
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
            <ChevronUp className="h-4 w-4 shrink-0 text-[#64748B]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#64748B]" />
          )}
        </button>

        {openSection.instagram && (
          <div className="space-y-2.5 px-3.5 pb-3.5 pt-1 sm:px-4 sm:pb-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-bold text-[#0A162E]">
                  Instagram Title
                </label>
                <input
                  type="text"
                  maxLength={2200}
                  value={instagram.caption}
                  onChange={(e) =>
                    onInstagramChange({...instagram, caption: e.target.value})
                  }
                  placeholder="Enter Instagram title"
                  className="studio-input mt-1 h-9 w-full rounded-lg px-3 text-sm"
                />
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#0A162E] cursor-pointer">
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
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 sm:p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex items-center gap-2 text-xs font-bold text-[#0A162E] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(instagram.publishAt)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        const def = getDefaultScheduleInputs(igScheduleTz, 60);
                        updateInstagramScheduleInputs(def.date, def.time, def.timeZone);
                      } else {
                        onInstagramChange({
                          ...instagram,
                          publishAt: null,
                        });
                      }
                    }}
                    className="h-4 w-4 accent-[#FF6A00]"
                  />
                  <CalendarClock className="h-4 w-4 text-[#FF6A00]" aria-hidden="true" />
                  Schedule Instagram Reel Date &amp; Time
                </label>
                <span className="text-[11px] text-[#64748B]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                      <label className="block text-[11px] font-semibold text-[#475569]">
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
                    <p className="text-[11px] font-semibold text-[#475569]">
                      Instagram Schedule Delivery Mode
                    </p>
                    <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[#0A162E] p-1">
                      <button
                        type="button"
                        onClick={() => {
                          onInstagramChange({
                            ...instagram,
                            temporaryMediaUrl: null,
                            scheduleFallback: 'auto',
                          });
                        }}
                        className={`h-8 rounded-lg px-2 text-[11px] font-bold transition-colors cursor-pointer ${
                          igScheduleMode === 'auto'
                            ? 'bg-[#FF6A00] text-white'
                            : 'text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        Auto Publish
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onInstagramChange({
                            ...instagram,
                            temporaryMediaUrl: null,
                            scheduleFallback: 'reminder',
                          });
                        }}
                        className={`h-8 rounded-lg px-2 text-[11px] font-bold transition-colors cursor-pointer ${
                          igScheduleMode === 'reminder'
                            ? 'bg-white text-[#0A162E]'
                            : 'text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        Scheduled Reminder
                      </button>
                    </div>
                  </div>

                  {igScheduleMode === 'auto' ? (
                    <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-emerald-700">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />
                      <span>
                        JEENEX LIVE automatically uploads your scheduled video to server storage, generates and verifies the temporary HTTPS URL required by Instagram, retains failed posts for retry, and auto-deletes temporary copies 24 hours after successful publishing.
                      </span>
                    </p>
                  ) : (
                    <p className="text-[11px] text-[#475569]">
                      JEENEX LIVE saves this as a Scheduled Reminder in Content &amp; History so you can trigger one-tap Instagram publishing at your scheduled time.
                    </p>
                  )}

                  {igScheduleValidation && !igScheduleValidation.valid && (
                    <p className="text-[11px] font-semibold text-rose-600">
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
