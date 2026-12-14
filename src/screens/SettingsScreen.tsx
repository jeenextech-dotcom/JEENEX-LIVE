import {FormEvent, useState} from 'react';
import {
  Bell,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Info,
  LogOut,
  RefreshCw,
  Sliders,
  User,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {PWAInstallButton} from '../components/PWAInstallButton';
import {getFacebookPermissionSummary} from '../services/platformConnectionSync';
import {
  AppLanguageOption,
  AppSettingsState,
  BitrateOption,
  CameraOrientationOption,
  PlatformAccount,
  PlatformId,
  UserProfile,
  VideoQualityOption,
  VideoResolutionOption,
} from '../types/app';

interface SettingsScreenProps {
  user: UserProfile;
  platforms: Record<PlatformId, PlatformAccount>;
  settings: AppSettingsState;
  isRefreshingConnections?: boolean;
  onRefreshConnections?: () => void;
  onUpdateUser: (next: UserProfile) => void;
  onUpdateSettings: (next: AppSettingsState) => void;
  onOpenConnectFlow: (platform: PlatformAccount) => void;
  onDisconnectPlatform: (id: PlatformId) => void;
  onReplaySplash: () => void;
  onSignOut: () => void;
  onNotify: (msg: string) => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

const FAQ_ITEMS = [
  {
    q: 'Which platform features are connected to real APIs?',
    a: 'YouTube (channel OAuth, direct resumable Video/Shorts uploads, custom thumbnails & scheduling), Facebook Pages (Meta OAuth, Page selection, direct Page Video & Reels upload, thumbnails & scheduling), Instagram Unified Login (Professional account connection & automatic Reel publishing from your device video), and Live Studio real-time WebSocket + FFmpeg RTMPS multi-streaming all use live backend integrations.',
  },
  {
    q: 'How does automatic Instagram Reels publishing work without pasting links?',
    a: 'Select a video from your device and publish directly from JEENEX LIVE. When Instagram Reels is selected, your video is streamed automatically through a temporary short-lived HTTPS relay during publishing and deleted immediately once Instagram confirms ingestion—zero manual links and zero permanent server storage.',
  },
  {
    q: 'Where are my videos, schedules, and publishing history stored?',
    a: 'Selected videos and thumbnails stay in your own device browser storage (IndexedDB) — never stored on JEENEX LIVE servers or Firestore. Publishing history, schedules, and connected account summaries persist in Cloud Firestore when signed in with Google.',
  },
];

export function SettingsScreen({
  user,
  platforms,
  settings,
  isRefreshingConnections = false,
  onRefreshConnections,
  onUpdateUser,
  onUpdateSettings,
  onOpenConnectFlow,
  onDisconnectPlatform,
  onReplaySplash,
  onSignOut,
  onNotify,
}: SettingsScreenProps) {
  const [nameInput, setNameInput] = useState(user.name);
  const [contactInput, setContactInput] = useState(user.contact);
  const [bioInput, setBioInput] = useState(user.bio);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  const handleSaveProfile = (e: FormEvent) => {
    e.preventDefault();
    onUpdateUser({
      ...user,
      name: nameInput.trim() || user.name,
      contact: contactInput.trim() || user.contact,
      bio: bioInput.trim(),
    });
    onNotify('Profile preferences saved');
  };

  const ToggleRow = ({
    label,
    description,
    checked,
    onChange,
  }: {
    label: string;
    description: string;
    checked: boolean;
    onChange: (val: boolean) => void;
  }) => (
    <div className="flex items-center justify-between gap-4 py-3">
      <div>
        <p className="text-sm font-semibold text-slate-900">{label}</p>
        <p className="text-xs text-slate-500">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
          checked ? 'bg-[#FF6A00]' : 'bg-slate-300'
        }`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left Column */}
      <div className="space-y-6 lg:col-span-6">
        {/* 1. My Profile */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center gap-2.5">
            <User className="h-5 w-5 text-[#0D47A1]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              1. My Profile
            </h2>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-3">
            <div>
              <label htmlFor="prof-name" className="block text-xs font-semibold text-slate-700">
                Display Name
              </label>
              <input
                id="prof-name"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prof-contact" className="block text-xs font-semibold text-slate-700">
                Email or Mobile
              </label>
              <input
                id="prof-contact"
                type="text"
                value={contactInput}
                onChange={(e) => setContactInput(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prof-bio" className="block text-xs font-semibold text-slate-700">
                Creator Bio
              </label>
              <input
                id="prof-bio"
                type="text"
                value={bioInput}
                onChange={(e) => setBioInput(e.target.value)}
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                className="h-11 rounded-xl bg-[#0D47A1] px-5 text-xs font-bold text-white hover:bg-[#0A1E4D] cursor-pointer"
              >
                Save Profile
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-[#E53935] hover:bg-[#E53935]/5 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          </form>
        </section>

        {/* 2. Platform Connections */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              2. Platform Connections
            </h2>
            {onRefreshConnections && (
              <button
                type="button"
                onClick={onRefreshConnections}
                disabled={isRefreshingConnections}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-semibold text-[#0D47A1] hover:bg-slate-100 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingConnections ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {isRefreshingConnections ? 'Syncing...' : 'Refresh Status'}
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100">
            {PLATFORM_IDS.map((id) => {
              const p = platforms[id];
              const isConnected = p.status === 'connected';
              const fbPerm =
                id === 'facebook' && isConnected
                  ? getFacebookPermissionSummary(p)
                  : null;
              const fbPublishBlocked = Boolean(fbPerm && !fbPerm.canPublishVideos);
              const lowerNote = p.note?.toLowerCase() ?? '';
              const showStatusNote =
                Boolean(p.note) &&
                !p.note?.startsWith('Connect via official') &&
                (!isConnected ||
                  fbPublishBlocked ||
                  lowerNote.includes('missing') ||
                  lowerNote.includes('without') ||
                  lowerNote.includes('requires') ||
                  lowerNote.includes('discovery only') ||
                  lowerNote.includes('did not confirm') ||
                  lowerNote.includes('granular_scopes') ||
                  lowerNote.includes('create_content') ||
                  lowerNote.includes('invalid'));
              return (
                <div
                  key={id}
                  className="flex items-center justify-between gap-3 py-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {p.profilePictureUrl && isConnected ? (
                      <img
                        src={p.profilePictureUrl}
                        alt={p.accountHandle}
                        className="h-9 w-9 rounded-full object-cover border border-slate-200 shrink-0 bg-slate-100"
                      />
                    ) : (
                      <PlatformIcon platform={id} size="sm" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900">{p.name}</p>
                      <p className="truncate text-xs text-slate-500">
                        {isConnected
                          ? fbPublishBlocked
                            ? `${p.accountHandle} · Publishing Blocked`
                            : p.accountHandle
                          : 'Disconnected'}
                      </p>
                      {showStatusNote && (
                        <p
                          className={`mt-0.5 text-[11px] leading-snug ${
                            isConnected ? 'text-amber-700' : 'text-rose-700'
                          }`}
                        >
                          {p.note}
                        </p>
                      )}
                    </div>
                  </div>
                  {isConnected ? (
                    <div className="flex items-center gap-2 shrink-0">
                      {id === 'facebook' && (
                        <button
                          type="button"
                          onClick={() => onOpenConnectFlow(p)}
                          className="h-10 rounded-xl border border-[#0D47A1]/25 bg-[#0D47A1]/5 px-3 text-xs font-semibold text-[#0D47A1] hover:bg-[#0D47A1]/10 whitespace-nowrap cursor-pointer"
                        >
                          Switch Page
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDisconnectPlatform(id)}
                        className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-[#E53935] hover:bg-[#E53935]/10 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Disconnect
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(p)}
                      className="h-10 rounded-xl bg-[#0D47A1] px-3 text-xs font-semibold text-white hover:bg-[#0A1E4D] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Connect
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 3. Live Stream Settings + 4. Video Quality + 5. Resolution + 6. Bitrate + 7. Camera Orientation */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-[#FF6A00]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              3–7. Live Stream &amp; Video Encoding
            </h2>
          </div>

          <div className="divide-y divide-slate-100">
            <ToggleRow
              label="3. Auto-Record Local Copy"
              description="Save a local stream recording preference for Studio sessions"
              checked={settings.autoRecordLocalCopy}
              onChange={(val) =>
                onUpdateSettings({...settings, autoRecordLocalCopy: val})
              }
            />
            <ToggleRow
              label="Low-Latency Mode"
              description="Prefer faster audience interaction over buffer depth"
              checked={settings.lowLatencyMode}
              onChange={(val) =>
                onUpdateSettings({...settings, lowLatencyMode: val})
              }
            />
            <ToggleRow
              label="Stream Chat Overlay"
              description="Display broadcast activity panel during Active Broadcast"
              checked={settings.streamChatOverlay}
              onChange={(val) =>
                onUpdateSettings({...settings, streamChatOverlay: val})
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="set-quality" className="block text-xs font-semibold text-slate-700">
                4. Video Quality
              </label>
              <select
                id="set-quality"
                value={settings.videoQuality}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    videoQuality: e.target.value as VideoQualityOption,
                  })
                }
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="Standard (SD)">Standard (SD)</option>
                <option value="High (HD)">High (HD)</option>
                <option value="Ultra (Full HD)">Ultra (Full HD)</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-res" className="block text-xs font-semibold text-slate-700">
                5. Resolution
              </label>
              <select
                id="set-res"
                value={settings.resolution}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    resolution: e.target.value as VideoResolutionOption,
                  })
                }
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="480p">480p</option>
                <option value="720p">720p</option>
                <option value="1080p">1080p</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-bitrate" className="block text-xs font-semibold text-slate-700">
                6. Bitrate
              </label>
              <select
                id="set-bitrate"
                value={settings.bitrate}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    bitrate: e.target.value as BitrateOption,
                  })
                }
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="2500 kbps">2500 kbps</option>
                <option value="4500 kbps">4500 kbps</option>
                <option value="6000 kbps">6000 kbps</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-orient" className="block text-xs font-semibold text-slate-700">
                7. Camera Orientation
              </label>
              <select
                id="set-orient"
                value={settings.cameraOrientation}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    cameraOrientation: e.target.value as CameraOrientationOption,
                  })
                }
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="Portrait (9:16)">Portrait (9:16)</option>
                <option value="Landscape (16:9)">Landscape (16:9)</option>
                <option value="Auto">Auto</option>
              </select>
            </div>
          </div>
        </section>
      </div>

      {/* Right Column */}
      <div className="space-y-6 lg:col-span-6">
        {/* 8. App Preferences + 9. Notifications + 10. Language */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
          <div className="flex items-center gap-2.5">
            <Bell className="h-5 w-5 text-[#0D47A1]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              8–10. App Preferences, Notifications &amp; Language
            </h2>
          </div>

          <div className="divide-y divide-slate-100">
            <ToggleRow
              label="8. Confirm Before Going Live"
              description="Show pre-flight confirmation modal before starting RTMPS broadcast"
              checked={settings.confirmBeforeGoingLive}
              onChange={(val) =>
                onUpdateSettings({...settings, confirmBeforeGoingLive: val})
              }
            />
            <ToggleRow
              label="9. Scheduled Stream Reminders"
              description="Notify 15 minutes before scheduled live broadcasts"
              checked={settings.scheduledReminders}
              onChange={(val) =>
                onUpdateSettings({...settings, scheduledReminders: val})
              }
            />
            <ToggleRow
              label="Platform Connection Alerts"
              description="Alert if a live destination reports a relay error or drops"
              checked={settings.connectionAlerts}
              onChange={(val) =>
                onUpdateSettings({...settings, connectionAlerts: val})
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="set-start" className="block text-xs font-semibold text-slate-700">
                Default Start Screen
              </label>
              <select
                id="set-start"
                value={settings.defaultStartScreen}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    defaultStartScreen: e.target.value as 'dashboard' | 'studio',
                  })
                }
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="dashboard">Home Dashboard</option>
                <option value="studio">Live Studio</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-lang" className="block text-xs font-semibold text-slate-700">
                10. Language
              </label>
              <select
                id="set-lang"
                value={settings.language}
                onChange={(e) => {
                  const lang = e.target.value as AppLanguageOption;
                  onUpdateSettings({...settings, language: lang});
                  onNotify(`Language preference set to ${lang}`);
                }}
                className="mt-1 h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none cursor-pointer"
              >
                <option value="English">English</option>
                <option value="Hindi">Hindi</option>
                <option value="Spanish">Spanish</option>
                <option value="French">French</option>
              </select>
            </div>
          </div>
        </section>

        {/* 11. Help & Support */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center gap-2.5">
            <HelpCircle className="h-5 w-5 text-[#FF6A00]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              11. Help &amp; Support
            </h2>
          </div>

          <div className="divide-y divide-slate-100">
            {FAQ_ITEMS.map((faq, idx) => {
              const isOpen = openFaqIndex === idx;
              return (
                <div key={faq.q} className="py-2">
                  <button
                    type="button"
                    onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm font-semibold text-slate-900 cursor-pointer"
                  >
                    <span>{faq.q}</span>
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
                    )}
                  </button>
                  {isOpen && (
                    <p className="pb-2 text-xs leading-relaxed text-slate-600">{faq.a}</p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* 12. Plan Architecture (No Payment Processing Yet) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h2 className="font-display text-base font-bold text-[#0A1E4D]">
            12. Plan &amp; Access Capabilities
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Personal Creator tier active (no payment processing enabled). Architecture supports multi-tier expansion:
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {[
              {name: 'Free Personal', detail: 'Active · Live + Video + Shorts'},
              {name: 'Creator Plan', detail: 'Future · Up to 3 seats'},
              {name: 'Professional', detail: 'Future · Team & Priority Queue'},
            ].map((tier, index) => (
              <div
                key={tier.name}
                className={`rounded-xl border p-3 text-xs ${
                  index === 0
                    ? 'border-[#0D47A1] bg-[#0D47A1]/5'
                    : 'border-slate-200 bg-slate-50'
                }`}
              >
                <p className="font-bold text-[#0A1E4D]">{tier.name}</p>
                <p className="mt-0.5 text-[11px] text-slate-600">{tier.detail}</p>
              </div>
            ))}
          </div>
        </section>

        {/* 13. Install Mobile App (PWA) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#0A1E4D]">
              13. Install JEENEX LIVE App (PWA)
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Install JEENEX LIVE on Android Chrome, desktop Chrome/Edge, or iPhone/iPad Safari (Add to Home Screen) for a standalone creator studio experience.
            </p>
          </div>
          <PWAInstallButton variant="card" />
        </section>

        {/* 14. About JEENEX LIVE */}
        <section className="rounded-2xl border border-slate-200 bg-[#0A1E4D] p-5 text-white shadow-xs">
          <div className="flex items-center gap-2.5">
            <Info className="h-5 w-5 text-[#FF6A00]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold">
              14. About JEENEX LIVE
            </h2>
          </div>

          <div className="mt-3 space-y-1.5 text-xs text-slate-300">
            <p className="text-sm font-bold text-white">
              JEENEX LIVE — Phase 2 Creator Studio
            </p>
            <p>Developer Brand: JEENEX.TECH</p>
            <p>Tagline: One App. Live Everywhere.</p>
            <p className="pt-2 leading-relaxed text-slate-300">
              Multi-platform live streaming, normal video publishing, and Shorts/Reels workflows built on Firebase Auth, Cloud Firestore, and Render Web/Static hosting.
            </p>
          </div>

          <button
            type="button"
            onClick={onReplaySplash}
            className="mt-4 h-11 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white hover:bg-[#E65F00] cursor-pointer"
          >
            Preview Splash Screen
          </button>
        </section>
      </div>
    </div>
  );
}
