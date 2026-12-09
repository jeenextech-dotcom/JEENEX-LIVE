import {useState} from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  Video,
  X,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {
  PlatformAccount,
  PlatformId,
  StudioConfig,
  VideoQualityOption,
  VideoResolutionOption,
} from '../types/app';

interface LiveStudioScreenProps {
  config: StudioConfig;
  platforms: Record<PlatformId, PlatformAccount>;
  onUpdateConfig: (next: StudioConfig) => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onStartLiveConfirmed: () => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function LiveStudioScreen({
  config,
  platforms,
  onUpdateConfig,
  onOpenConnectFlow,
  onStartLiveConfirmed,
}: LiveStudioScreenProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  const selectedCount = PLATFORM_IDS.filter(
    (id) => config.selectedPlatforms[id] && platforms[id].status === 'connected'
  ).length;

  const togglePlatform = (id: PlatformId) => {
    if (platforms[id].status !== 'connected') {
      onOpenConnectFlow(platforms[id]);
      return;
    }
    onUpdateConfig({
      ...config,
      selectedPlatforms: {
        ...config.selectedPlatforms,
        [id]: !config.selectedPlatforms[id],
      },
    });
  };

  const handleRequestStart = () => {
    setValidationError(null);
    if (!config.title.trim()) {
      setValidationError('Please enter a Live Title before starting your broadcast.');
      return;
    }
    if (selectedCount === 0) {
      setValidationError('Select at least one connected platform (YouTube, Facebook, or Instagram).');
      return;
    }
    setConfirmOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left/Top: Camera Preview & Hardware Controls */}
        <div className="space-y-4 lg:col-span-7">
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-[#0A1E4D] shadow-sm">
            {/* Top Preview Bar */}
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-white">
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({
                    ...config,
                    cameraFacing: config.cameraFacing === 'front' ? 'back' : 'front',
                  })
                }
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-white/10 px-3.5 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Camera: {config.cameraFacing === 'front' ? 'Front' : 'Back'}
              </button>

              <div className="flex items-center gap-2 font-mono text-xs text-slate-200 tabular-nums">
                <span>{config.resolution}</span>
                <span aria-hidden="true">·</span>
                <span>{config.quality.split(' ')[0]}</span>
              </div>
            </div>

            {/* Camera Preview Viewport */}
            <div className="relative aspect-video w-full bg-slate-950">
              {config.cameraEnabled ? (
                <>
                  <img
                    src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
                    alt="Studio camera preview placeholder"
                    referrerPolicy="no-referrer"
                    className={`h-full w-full object-cover transition-transform duration-300 ${
                      config.cameraFacing === 'back' ? 'scale-105' : 'scale-100'
                    }`}
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/25" />
                </>
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center bg-[#091536] p-6 text-center text-white">
                  <CameraOff className="mb-3 h-10 w-10 text-slate-400" aria-hidden="true" />
                  <p className="font-display text-base font-semibold">Camera Turned Off</p>
                  <p className="mt-1 text-xs text-slate-300">
                    Audio-only placeholder active · Tap Camera to turn back on
                  </p>
                </div>
              )}

              {/* Preview Footer Overlay */}
              <div className="absolute bottom-3 left-4 right-4 flex items-center justify-between text-xs font-medium text-white">
                <span>
                  {config.cameraEnabled
                    ? `Preview Ready (${config.cameraFacing === 'front' ? 'Front Lens' : 'Rear Lens'})`
                    : 'Camera Off'}
                </span>
                <span>{config.micEnabled ? 'Mic Active' : 'Mic Muted'}</span>
              </div>
            </div>

            {/* Hardware Controls Bar */}
            <div className="grid grid-cols-2 gap-2.5 bg-white p-4 sm:grid-cols-4">
              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({...config, micEnabled: !config.micEnabled})
                }
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  config.micEnabled
                    ? 'border-slate-200 bg-slate-50 text-[#0A1E4D] hover:bg-slate-100'
                    : 'border-[#E53935]/40 bg-[#E53935]/10 text-[#B71C1C]'
                }`}
              >
                {config.micEnabled ? (
                  <>
                    <Mic className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                    Mic ON
                  </>
                ) : (
                  <>
                    <MicOff className="h-4 w-4" aria-hidden="true" />
                    Mic OFF
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({...config, cameraEnabled: !config.cameraEnabled})
                }
                className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors cursor-pointer ${
                  config.cameraEnabled
                    ? 'border-slate-200 bg-slate-50 text-[#0A1E4D] hover:bg-slate-100'
                    : 'border-[#E53935]/40 bg-[#E53935]/10 text-[#B71C1C]'
                }`}
              >
                {config.cameraEnabled ? (
                  <>
                    <Camera className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                    Cam ON
                  </>
                ) : (
                  <>
                    <CameraOff className="h-4 w-4" aria-hidden="true" />
                    Cam OFF
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateConfig({
                    ...config,
                    cameraFacing: config.cameraFacing === 'front' ? 'back' : 'front',
                  })
                }
                className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-[#0A1E4D] hover:bg-slate-100 cursor-pointer"
              >
                <Video className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                {config.cameraFacing === 'front' ? 'Front' : 'Back'}
              </button>

              <div className="flex items-center">
                <select
                  aria-label="Resolution"
                  value={config.resolution}
                  onChange={(e) =>
                    onUpdateConfig({
                      ...config,
                      resolution: e.target.value as VideoResolutionOption,
                    })
                  }
                  className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-[#0A1E4D] focus:border-[#0D47A1] focus:outline-none cursor-pointer"
                >
                  <option value="480p">480p SD</option>
                  <option value="720p">720p HD</option>
                  <option value="1080p">1080p FHD</option>
                </select>
              </div>
            </div>
          </div>

          {/* Quality Selector Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="mb-2.5 text-xs font-bold text-[#0A1E4D]">Video Quality</p>
            <div className="grid grid-cols-3 gap-2">
              {(
                ['Standard (SD)', 'High (HD)', 'Ultra (Full HD)'] as VideoQualityOption[]
              ).map((q) => {
                const active = config.quality === q;
                return (
                  <button
                    key={q}
                    type="button"
                    onClick={() => onUpdateConfig({...config, quality: q})}
                    className={`min-h-[44px] rounded-xl border px-2 text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-[#0D47A1] bg-[#0D47A1] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {q}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right/Bottom: Platform Selection, Stream Info & START LIVE */}
        <div className="space-y-5 lg:col-span-5">
          {/* Platform Selection Checkboxes */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              Go Live On
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Select connected destinations for this prototype stream
            </p>

            <div className="mt-4 divide-y divide-slate-100">
              {PLATFORM_IDS.map((id) => {
                const p = platforms[id];
                const isConnected = p.status === 'connected';
                const checked = isConnected && config.selectedPlatforms[id];

                return (
                  <div
                    key={id}
                    className="flex min-h-[56px] items-center justify-between gap-3 py-2.5"
                  >
                    <label className="flex flex-1 items-center gap-3 cursor-pointer">
                      <PlatformIcon platform={id} size="sm" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">{p.name}</p>
                        <p
                          className={`text-xs font-medium ${
                            isConnected ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {isConnected ? `Connected · ${p.accountHandle}` : 'Not Connected'}
                        </p>
                      </div>
                    </label>

                    {isConnected ? (
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePlatform(id)}
                        aria-label={`Stream to ${p.name}`}
                        className="h-5 w-5 rounded accent-[#FF6A00] cursor-pointer"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => onOpenConnectFlow(p)}
                        className="h-9 rounded-lg bg-[#0D47A1] px-3 text-xs font-semibold text-white hover:bg-[#0A1E4D] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Connect
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Title & Description */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
            <div>
              <label htmlFor="live-title" className="block text-xs font-bold text-[#0A1E4D]">
                Live Title
              </label>
              <input
                id="live-title"
                type="text"
                value={config.title}
                onChange={(e) => onUpdateConfig({...config, title: e.target.value})}
                placeholder="Enter broadcast title"
                maxLength={80}
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="live-description"
                className="block text-xs font-bold text-[#0A1E4D]"
              >
                Live Description
              </label>
              <textarea
                id="live-description"
                rows={3}
                value={config.description}
                onChange={(e) =>
                  onUpdateConfig({...config, description: e.target.value})
                }
                placeholder="What is this live stream about?"
                maxLength={240}
                className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            {validationError && (
              <div
                role="alert"
                className="rounded-xl border border-[#E53935]/30 bg-[#E53935]/10 px-3.5 py-2.5 text-xs font-medium text-[#B71C1C]"
              >
                {validationError}
              </div>
            )}

            <button
              type="button"
              onClick={handleRequestStart}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-6 text-sm font-bold text-white shadow-sm transition-colors hover:bg-[#E65F00] cursor-pointer"
            >
              <Radio className="h-4 w-4" aria-hidden="true" />
              START LIVE
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Modal Before Starting Prototype Broadcast */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/65 p-0 backdrop-blur-xs sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="start-live-modal-title"
        >
          <div className="w-full max-w-md rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="start-live-modal-title"
                  className="font-display text-lg font-bold text-[#0A1E4D]"
                >
                  Confirm Prototype Broadcast
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Simulated broadcast check before going on air
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                aria-label="Cancel broadcast start"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-700">
              <p>
                <span className="font-semibold text-[#0A1E4D]">Title:</span>{' '}
                {config.title}
              </p>
              <p>
                <span className="font-semibold text-[#0A1E4D]">Stream Setup:</span>{' '}
                {config.resolution} · {config.quality} ·{' '}
                {config.micEnabled ? 'Mic ON' : 'Mic OFF'} ·{' '}
                {config.cameraEnabled ? 'Camera ON' : 'Camera OFF'}
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="font-semibold text-[#0A1E4D]">Targets:</span>
                {PLATFORM_IDS.filter(
                  (id) => config.selectedPlatforms[id] && platforms[id].status === 'connected'
                ).map((id) => (
                  <span key={id} className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {platforms[id].name}
                  </span>
                ))}
              </div>
            </div>

            <div className="mt-5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Review Setup
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmOpen(false);
                  onStartLiveConfirmed();
                }}
                className="h-11 flex-1 rounded-xl bg-[#E53935] text-sm font-bold text-white hover:bg-[#C62828] cursor-pointer"
              >
                Confirm &amp; Go Live
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
