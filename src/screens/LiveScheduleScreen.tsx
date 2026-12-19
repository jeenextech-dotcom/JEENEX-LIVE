import {FormEvent, useState} from 'react';
import {Calendar, Clock, Edit3, Plus, Radio, Trash2} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {PlatformId, ScheduledLiveItem} from '../types/app';

interface LiveScheduleScreenProps {
  schedules: ScheduledLiveItem[];
  onSaveSchedule: (item: ScheduledLiveItem, isEdit: boolean) => void;
  onDeleteSchedule: (id: string) => void;
  onLaunchInStudio: (item: ScheduledLiveItem) => void;
}

const PLATFORM_OPTIONS: {id: PlatformId; label: string}[] = [
  {id: 'youtube', label: 'YouTube'},
  {id: 'facebook', label: 'Facebook'},
  {id: 'instagram', label: 'Instagram'},
];

export function LiveScheduleScreen({
  schedules,
  onSaveSchedule,
  onDeleteSchedule,
  onLaunchInStudio,
}: LiveScheduleScreenProps) {
  const [formOpen, setFormOpen] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [date, setDate] = useState('2026-12-18');
  const [time, setTime] = useState('19:00');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>([
    'youtube',
    'facebook',
  ]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setDate('2026-12-18');
    setTime('19:00');
    setTitle('');
    setDescription('');
    setSelectedPlatforms(['youtube', 'facebook']);
    setErrorText(null);
  };

  const handleTogglePlatform = (id: PlatformId) => {
    setSelectedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]
    );
  };

  const handleStartEdit = (item: ScheduledLiveItem) => {
    setEditingId(item.id);
    setDate(item.date);
    setTime(item.time);
    setTitle(item.title);
    setDescription(item.description);
    setSelectedPlatforms(item.platforms);
    setErrorText(null);
    setFormOpen(true);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setErrorText(null);

    if (!title.trim()) {
      setErrorText('Please enter a Live Title.');
      return;
    }
    if (!date || !time) {
      setErrorText('Please choose both a date and time.');
      return;
    }
    if (selectedPlatforms.length === 0) {
      setErrorText('Select at least one platform for your scheduled broadcast.');
      return;
    }

    onSaveSchedule(
      {
        id: editingId ?? `sch-${Date.now()}`,
        date,
        time,
        title: title.trim(),
        description: description.trim() || 'Scheduled multi-platform studio session.',
        platforms: selectedPlatforms,
      },
      Boolean(editingId)
    );
    resetForm();
  };

  return (
    <div className="space-y-5">
      {/* Glowing Scheduled Hero Banner */}
      <section className="studio-hero-banner rounded-[22px] p-5">
        <img
          src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-28 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/42 blur-2xl"
        />
        <div className="relative z-10 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-3.5">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-fuchsia-400/20 text-white ring-1 ring-fuchsia-200/35 shadow-[0_0_22px_rgba(217,70,239,0.45)]">
              <Calendar className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <h2 className="font-display text-xl font-extrabold text-white">
                Scheduled <span className="text-[#FFB020]">Broadcasts</span>
              </h2>
              <p className="text-xs text-slate-200/85">
                Plan upcoming YouTube, Facebook &amp; Instagram live streams
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              if (editingId) resetForm();
              setFormOpen((prev) => !prev);
            }}
            className="btn-studio-orange inline-flex h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-extrabold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Schedule Live
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Create / Edit Form */}
        {formOpen && (
          <form
            onSubmit={handleSubmit}
            className="studio-glass space-y-4 rounded-2xl p-5 lg:col-span-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#0A162E]">
                {editingId ? 'Edit Scheduled Stream' : 'New Broadcast Schedule'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs font-bold text-[#FF6A00] hover:underline cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            {errorText && (
              <div
                role="alert"
                className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700"
              >
                {errorText}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="sch-date" className="block text-xs font-bold text-[#0A162E]">
                  Date
                </label>
                <input
                  id="sch-date"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm"
                />
              </div>

              <div>
                <label htmlFor="sch-time" className="block text-xs font-bold text-[#0A162E]">
                  Time
                </label>
                <input
                  id="sch-time"
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm"
                />
              </div>
            </div>

            <div>
              <label htmlFor="sch-title" className="block text-xs font-bold text-[#0A162E]">
                Title
              </label>
              <input
                id="sch-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Weekly Creator Live"
                maxLength={80}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="sch-desc" className="block text-xs font-bold text-[#0A162E]">
                Description
              </label>
              <textarea
                id="sch-desc"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Live Q&A and Content Planning"
                maxLength={200}
                className="studio-input mt-1.5 w-full rounded-xl p-3.5 text-sm"
              />
            </div>

            <div>
              <p className="mb-2 text-xs font-bold text-[#0A162E]">
                Target Platforms
              </p>
              <div className="grid grid-cols-3 gap-2">
                {PLATFORM_OPTIONS.map(({id, label}) => {
                  const checked = selectedPlatforms.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleTogglePlatform(id)}
                      className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-bold transition-colors cursor-pointer ${
                        checked
                          ? 'border-[#FF6A00] bg-[#FFF3EB] text-[#0A162E]'
                          : 'border-[#CBD5E1] bg-white text-[#64748B] hover:border-[#0A162E]/40 hover:text-[#0A162E]'
                      }`}
                    >
                      <PlatformIcon platform={id} size="sm" />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              className="btn-studio-orange h-12 w-full rounded-xl px-4 text-sm font-bold cursor-pointer"
            >
              {editingId ? 'Update Schedule' : 'Save Schedule'}
            </button>
          </form>
        )}

        {/* Upcoming Live List */}
        <div
          className={`${formOpen ? 'lg:col-span-7' : 'lg:col-span-12'} space-y-4`}
        >
          <h3 className="font-display text-base font-bold text-[#0A162E]">
            Upcoming Streams ({schedules.length})
          </h3>

          {schedules.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#CBD5E1] bg-white p-10 text-center">
              <p className="font-display text-base font-bold text-[#0A162E]">
                No upcoming streams scheduled
              </p>
              <p className="mt-1 text-sm text-[#64748B]">
                Use the schedule form to plan your next multi-platform broadcast.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {schedules.map((item) => (
                <article
                  key={item.id}
                  className="studio-glass rounded-2xl p-5"
                >
                  <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                    <div className="space-y-2 min-w-0">
                      <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-[#0A162E] font-mono tabular-nums">
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#F1F5F9] px-2 py-0.5">
                          <Calendar className="h-3.5 w-3.5 text-[#0A162E]" aria-hidden="true" />
                          {item.date}
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FFF3EB] px-2 py-0.5 text-[#C2410C]">
                          <Clock className="h-3.5 w-3.5 text-[#FF6A00]" aria-hidden="true" />
                          {item.time}
                        </span>
                      </div>

                      <h4 className="font-display text-base font-bold text-[#0A162E]">
                        {item.title}
                      </h4>
                      <p className="text-sm text-[#475569]">{item.description}</p>

                      <div className="flex items-center gap-2 pt-1">
                        {item.platforms.map((p) => (
                          <PlatformIcon key={p} platform={p} size="sm" />
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onLaunchInStudio(item)}
                        className="btn-studio-navy inline-flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold whitespace-nowrap cursor-pointer"
                      >
                        <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                        Open in Studio
                      </button>

                      <button
                        type="button"
                        onClick={() => handleStartEdit(item)}
                        aria-label={`Edit ${item.title}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#CBD5E1] bg-white text-[#0A162E] hover:bg-[#F8FAFC] cursor-pointer"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteSchedule(item.id)}
                        aria-label={`Delete ${item.title}`}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
