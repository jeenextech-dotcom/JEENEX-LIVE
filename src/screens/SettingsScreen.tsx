import {FormEvent, useEffect, useState} from 'react';
import {
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Info,
  LogOut,
  Mail,
  RefreshCw,
  Sliders,
  Sparkles,
  User,
} from 'lucide-react';
import {JeenexLogo, PlatformIcon} from '../components/BrandLogo';
import {SafeAvatarImg} from '../components/SafeAvatarImg';
import {
  resendCustomerVerificationEmail,
  sendCustomerPasswordReset,
} from '../services/googleAuthService';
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
  onOpenConnectAll?: () => void;
  onDisconnectPlatform: (id: PlatformId) => void;
  onReplaySplash?: () => void;
  onSignOut: () => void;
  onNotify: (msg: string) => void;
}

const PLATFORM_IDS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

const FAQ_ITEMS = [
  {
    q: 'Which platforms can I publish and stream to?',
    a: 'Connect your YouTube Channel, Facebook Page, and Instagram Professional account to go live across multiple platforms simultaneously, upload long-form videos, publish Shorts & Reels, and schedule upcoming broadcasts.',
  },
  {
    q: 'How does Instagram Reels publishing work from my device?',
    a: 'Select any clip from your device and publish directly from JEENEX LIVE. When Instagram is selected, your video is delivered securely during publishing with no manual links required.',
  },
  {
    q: 'How are my account data and video drafts handled?',
    a: 'Your selected video files and thumbnails stay privately on your device until you publish. Your profile, connected platforms, schedules, and publishing history remain synced to your personal JEENEX LIVE account.',
  },
];

function isGenuineSettingsErrorNote(note?: string): boolean {
  if (!note) return false;
  if (
    note.startsWith('Connect ') ||
    note.startsWith('Subject to ') ||
    note.startsWith('Meta Graph API is configured') ||
    note.startsWith('YouTube Data API') ||
    note.startsWith('Instagram Graph API')
  ) {
    return false;
  }
  const lower = note.toLowerCase();
  return (
    note.startsWith('[') ||
    lower.includes('expired') ||
    lower.includes('revoked') ||
    lower.includes('failed') ||
    lower.includes('denied') ||
    lower.includes('not found') ||
    lower.includes('error')
  );
}

export function SettingsScreen({
  user,
  platforms,
  settings,
  isRefreshingConnections = false,
  onRefreshConnections,
  onUpdateUser,
  onUpdateSettings,
  onOpenConnectFlow,
  onOpenConnectAll,
  onDisconnectPlatform,
  onSignOut,
  onNotify,
}: SettingsScreenProps) {
  const [nameInput, setNameInput] = useState(user.name);
  const [contactInput, setContactInput] = useState(user.contact);
  const [bioInput, setBioInput] = useState(user.bio);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);
  const [isSendingAuthEmail, setIsSendingAuthEmail] = useState(false);

  useEffect(() => {
    setNameInput(user.name);
    setContactInput(user.contact);
    setBioInput(user.bio);
  }, [user.uid, user.name, user.contact, user.bio]);

  const connectedCount = PLATFORM_IDS.filter(
    (id) => platforms[id].status === 'connected'
  ).length;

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

  const handleResendVerification = async () => {
    if (isSendingAuthEmail) return;
    setIsSendingAuthEmail(true);
    const result = await resendCustomerVerificationEmail();
    setIsSendingAuthEmail(false);
    onNotify(result.message);
  };

  const handleSendPasswordReset = async () => {
    if (isSendingAuthEmail) return;
    const targetEmail = user.email || user.contact;
    if (!targetEmail || !targetEmail.includes('@')) {
      onNotify('Add a valid account email first.');
      return;
    }
    setIsSendingAuthEmail(true);
    const result = await sendCustomerPasswordReset(targetEmail);
    setIsSendingAuthEmail(false);
    onNotify(result.message);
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
        <p className="text-sm font-bold text-[#0A162E]">{label}</p>
        <p className="text-xs text-[#64748B]">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
          checked
            ? 'border-[#FF6A00] bg-[#FF6A00]'
            : 'border-[#CBD5E1] bg-slate-200'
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
    <div className="space-y-5">
      {/* Glowing Account & Settings Hero Banner */}
      <section className="studio-hero-banner rounded-[22px] p-5">
        <img
          src="/src/assets/images/keynote_live_stage_1796795141968.jpg"
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 h-full w-3/5 object-cover opacity-24 mix-blend-screen"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-10 right-8 h-28 w-44 rounded-full bg-[#FF6A00]/40 blur-2xl"
        />
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <SafeAvatarImg
              src={user.avatarUrl}
              alt={user.name}
              className="h-12 w-12 shrink-0 rounded-2xl object-cover ring-2 ring-[#FF8533]/65 shadow-[0_0_20px_rgba(255,106,0,0.45)]"
              fallback={
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-lg font-extrabold text-white shadow-[0_0_22px_rgba(255,106,0,0.48)]">
                  {user.name.charAt(0).toUpperCase() || 'J'}
                </span>
              }
            />
            <div className="min-w-0">
              <h2 className="truncate font-display text-xl font-extrabold text-white">
                {user.name || 'Creator Account'}
              </h2>
              <p className="truncate text-xs text-slate-200/85">
                {user.contact || 'Account & Studio Preferences'}
              </p>
            </div>
          </div>

          <span className="rounded-full border border-[#FF9529]/45 bg-[#FF6A00]/20 px-3 py-1 text-[11px] font-bold text-[#FFD27D]">
            {user.authProvider === 'google'
              ? 'Google Account'
              : user.authProvider === 'email'
                ? 'Email Account'
                : 'Guest Session'}
          </span>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left Column */}
      <div className="space-y-5 lg:col-span-6">
        {/* Creator Profile */}
        <section className="studio-glass rounded-2xl p-5 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FFF3EB] text-[#FF6A00]">
                <User className="h-4 w-4" aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-bold text-[#0A162E]">
                My Profile
              </h2>
            </div>
            <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-0.5 text-[11px] font-bold text-[#0A162E]">
              {user.authProvider === 'google'
                ? 'Google Account'
                : user.authProvider === 'email'
                  ? 'Email Account'
                  : 'Guest Session'}
            </span>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-3.5">
            <div>
              <label htmlFor="prof-name" className="block text-xs font-bold text-[#0A162E]">
                Display Name
              </label>
              <input
                id="prof-name"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="prof-contact" className="block text-xs font-bold text-[#0A162E]">
                Email or Mobile
              </label>
              <input
                id="prof-contact"
                type="text"
                value={contactInput}
                onChange={(e) => setContactInput(e.target.value)}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            <div>
              <label htmlFor="prof-bio" className="block text-xs font-bold text-[#0A162E]">
                Creator Bio
              </label>
              <input
                id="prof-bio"
                type="text"
                value={bioInput}
                onChange={(e) => setBioInput(e.target.value)}
                placeholder="Tell viewers about your channel"
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3.5 text-sm"
              />
            </div>

            {user.authProvider === 'email' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  {user.emailVerified ? (
                    <>
                      <CheckCircle2
                        className="h-4 w-4 text-emerald-600 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="font-bold text-emerald-700">Email Verified</span>
                    </>
                  ) : (
                    <>
                      <Mail
                        className="h-4 w-4 text-amber-600 shrink-0"
                        aria-hidden="true"
                      />
                      <span className="font-bold text-amber-700">
                        Email Verification Pending
                      </span>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {!user.emailVerified && (
                    <button
                      type="button"
                      disabled={isSendingAuthEmail}
                      onClick={() => void handleResendVerification()}
                      className="font-bold text-[#FF6A00] hover:underline disabled:opacity-50 cursor-pointer"
                    >
                      Resend Verification
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isSendingAuthEmail}
                    onClick={() => void handleSendPasswordReset()}
                    className="font-bold text-[#0A162E] hover:underline disabled:opacity-50 cursor-pointer"
                  >
                    Reset Password
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                className="btn-studio-orange h-11 rounded-xl px-5 text-xs font-bold text-white cursor-pointer"
              >
                Save Profile
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex h-11 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 text-xs font-bold text-rose-700 transition hover:bg-rose-100 cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          </form>
        </section>

        {/* Platform Connections */}
        <section className="studio-glass rounded-2xl p-5 sm:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#0A162E]">
                Platform Connections
              </h2>
              <p className="text-xs text-[#64748B]">
                {connectedCount} of 3 destinations connected
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {connectedCount < 3 && onOpenConnectAll && (
                <button
                  type="button"
                  onClick={onOpenConnectAll}
                  className="btn-studio-navy inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-white cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  Connect All
                </button>
              )}
              {onRefreshConnections && (
                <button
                  type="button"
                  onClick={onRefreshConnections}
                  disabled={isRefreshingConnections}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] transition hover:bg-[#F8FAFC] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[#FF6A00] ${isRefreshingConnections ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {isRefreshingConnections ? 'Syncing...' : 'Refresh Status'}
                </button>
              )}
            </div>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            {PLATFORM_IDS.map((id) => {
              const p = platforms[id];
              const isConnected = p.status === 'connected';
              const isExpired = Boolean(p.isExpired);
              const showDisconnectedNote =
                !isConnected && isGenuineSettingsErrorNote(p.note);

              return (
                <div
                  key={id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3.5"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {isConnected ? (
                      <SafeAvatarImg
                        src={p.profilePictureUrl}
                        alt={p.accountHandle}
                        className="h-10 w-10 rounded-full object-cover border border-[#E2E8F0] shrink-0 bg-[#F8FAFC]"
                        fallback={<PlatformIcon platform={id} size="sm" />}
                      />
                    ) : (
                      <PlatformIcon platform={id} size="sm" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#0A162E]">{p.name}</p>
                      <p
                        className={`truncate text-xs ${
                          isConnected
                            ? 'font-semibold text-emerald-700'
                            : isExpired
                              ? 'font-semibold text-amber-700'
                              : 'text-[#64748B]'
                        }`}
                      >
                        {isConnected
                          ? `Connected · ${p.accountHandle}`
                          : isExpired
                            ? 'Session Expired'
                            : 'Not Connected'}
                      </p>
                      {showDisconnectedNote && (
                        <p
                          className={`mt-0.5 text-[11px] leading-snug ${
                            isExpired ? 'text-amber-700' : 'text-rose-600'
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
                          className="h-9 rounded-xl border border-[#CBD5E1] bg-white px-3 text-xs font-bold text-[#0A162E] hover:bg-[#F8FAFC] whitespace-nowrap cursor-pointer"
                        >
                          Switch Page
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDisconnectPlatform(id)}
                        className="h-9 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 transition hover:bg-rose-100 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        Disconnect
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenConnectFlow(p)}
                      className="btn-studio-navy h-9 rounded-xl px-3.5 text-xs font-bold text-white whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {isExpired ? 'Reconnect' : 'Connect'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Live Stream & Video Encoding */}
        <section className="studio-glass rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FFF3EB] text-[#FF6A00]">
              <Sliders className="h-4 w-4" aria-hidden="true" />
            </div>
            <h2 className="font-display text-base font-bold text-[#0A162E]">
              Live Stream &amp; Video Encoding
            </h2>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            <ToggleRow
              label="Auto-Record Local Copy"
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

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor="set-quality" className="block text-xs font-bold text-[#0A162E]">
                Video Quality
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
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
              >
                <option value="Standard (SD)">Standard (SD)</option>
                <option value="High (HD)">High (HD)</option>
                <option value="Ultra (Full HD)">Ultra (Full HD)</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-res" className="block text-xs font-bold text-[#0A162E]">
                Resolution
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
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
              >
                <option value="480p">480p</option>
                <option value="720p">720p</option>
                <option value="1080p">1080p</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-bitrate" className="block text-xs font-bold text-[#0A162E]">
                Bitrate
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
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
              >
                <option value="2500 kbps">2500 kbps</option>
                <option value="4500 kbps">4500 kbps</option>
                <option value="6000 kbps">6000 kbps</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-orient" className="block text-xs font-bold text-[#0A162E]">
                Camera Orientation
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
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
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
      <div className="space-y-5 lg:col-span-6">
        {/* App Preferences, Notifications & Language */}
        <section className="studio-glass rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FFF3EB] text-[#FF6A00]">
              <Bell className="h-4 w-4" aria-hidden="true" />
            </div>
            <h2 className="font-display text-base font-bold text-[#0A162E]">
              App Preferences &amp; Notifications
            </h2>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            <ToggleRow
              label="Confirm Before Going Live"
              description="Show pre-flight confirmation before starting a live broadcast"
              checked={settings.confirmBeforeGoingLive}
              onChange={(val) =>
                onUpdateSettings({...settings, confirmBeforeGoingLive: val})
              }
            />
            <ToggleRow
              label="Scheduled Stream Reminders"
              description="Remind you ahead of upcoming scheduled broadcasts"
              checked={settings.scheduledReminders}
              onChange={(val) =>
                onUpdateSettings({...settings, scheduledReminders: val})
              }
            />
            <ToggleRow
              label="Platform Connection Alerts"
              description="Alert if a live destination reports an error or disconnects"
              checked={settings.connectionAlerts}
              onChange={(val) =>
                onUpdateSettings({...settings, connectionAlerts: val})
              }
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor="set-start" className="block text-xs font-bold text-[#0A162E]">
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
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
              >
                <option value="dashboard">Creator Dashboard</option>
                <option value="studio">Live Studio</option>
              </select>
            </div>

            <div>
              <label htmlFor="set-lang" className="block text-xs font-bold text-[#0A162E]">
                Language
              </label>
              <select
                id="set-lang"
                value={settings.language}
                onChange={(e) => {
                  const lang = e.target.value as AppLanguageOption;
                  onUpdateSettings({...settings, language: lang});
                  onNotify(`Language preference set to ${lang}`);
                }}
                className="studio-input mt-1.5 h-11 w-full rounded-xl px-3 text-sm cursor-pointer"
              >
                <option value="English">English</option>
                <option value="Hindi">Hindi</option>
                <option value="Spanish">Spanish</option>
                <option value="French">French</option>
              </select>
            </div>
          </div>
        </section>

        {/* Help & Support */}
        <section className="studio-glass rounded-2xl p-5 sm:p-6">
          <div className="mb-3 flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#FFF3EB] text-[#FF6A00]">
              <HelpCircle className="h-4 w-4" aria-hidden="true" />
            </div>
            <h2 className="font-display text-base font-bold text-[#0A162E]">
              Help &amp; Support
            </h2>
          </div>

          <div className="divide-y divide-[#E2E8F0]">
            {FAQ_ITEMS.map((faq, idx) => {
              const isOpen = openFaqIndex === idx;
              return (
                <div key={faq.q} className="py-2">
                  <button
                    type="button"
                    onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                    className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm font-bold text-[#0A162E] cursor-pointer"
                  >
                    <span>{faq.q}</span>
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-[#FF6A00]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[#64748B]" />
                    )}
                  </button>
                  {isOpen && (
                    <p className="pb-2 text-xs leading-relaxed text-[#475569]">
                      {faq.a}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* About JEENEX LIVE — Glowing Dark Navy Signature Card */}
        <section className="studio-hero-banner rounded-2xl p-5 sm:p-6 text-white">
          <div className="relative z-10 flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#FF8533] to-[#FF4D00] text-white shadow-[0_0_16px_rgba(255,106,0,0.45)]">
                <Info className="h-4 w-4" aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-extrabold text-white">
                About JEENEX LIVE
              </h2>
            </div>
            <JeenexLogo size="sm" />
          </div>

          <div className="relative z-10 mt-4 space-y-2 text-xs text-slate-300">
            <p className="font-display text-sm font-bold text-white">
              JEENEX LIVE —{' '}
              <span className="text-[#FFB020]">One App. Live Everywhere.</span>
            </p>
            <p className="leading-relaxed text-slate-300">
              All-in-one creator studio for live multi-platform broadcasting,
              long-form video publishing, Shorts &amp; Reels creation, and
              scheduled releases across YouTube, Facebook, and Instagram.
            </p>
            <div className="mt-3 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2.5 text-[11px] font-medium text-slate-200">
              Created by{' '}
              <span className="font-bold text-[#FFB020]">JEENEX.TECH</span>
              <span className="mx-2 text-slate-500">|</span>
              Developed by{' '}
              <span className="font-bold text-white">JITENDRA GOVIND GOAR</span>
            </div>
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}
