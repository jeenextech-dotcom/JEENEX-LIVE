import {FormEvent, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  User,
} from 'lucide-react';
import {PlatformIcon} from '../components/BrandLogo';
import {
  GoogleAuthStartResult,
  sendCustomerPasswordReset,
  signInWithEmail,
  signUpWithEmail,
  startGoogleSignIn,
} from '../services/googleAuthService';
import {GoogleIdentityProfile} from '../types/app';

interface AuthScreenProps {
  onGoogleAuthenticated: (identity: GoogleIdentityProfile, isNewUser: boolean) => void;
  onEnterPrototypePreview: () => void;
}

type AuthTab = 'login' | 'signup' | 'reset';

function GoogleGLogo() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

function LiveBroadcastCamIcon() {
  return (
    <svg
      viewBox="0 0 38 30"
      className="h-6 w-7 shrink-0 sm:h-7 sm:w-8"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M21 5.5C25.5 5.5 29.5 9.5 29.5 14"
        stroke="#EE2B16"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M23.5 2C29.8 2 34.5 6.7 34.5 13"
        stroke="#EE2B16"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <rect x="2" y="13" width="17" height="12.5" rx="3" fill="#EE2B16" />
      <path d="M19 16.5L25.5 13V25.5L19 22V16.5Z" fill="#EE2B16" />
    </svg>
  );
}

export function AuthScreen({
  onGoogleAuthenticated,
  onEnterPrototypePreview,
}: AuthScreenProps) {
  const [activeTab, setActiveTab] = useState<AuthTab>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [devNotice, setDevNotice] = useState<
    Extract<GoogleAuthStartResult, {status: 'unconfigured_prototype'}> | null
  >(null);

  const switchTab = (next: AuthTab) => {
    setActiveTab(next);
    setAuthError(null);
    setAuthSuccess(null);
    setDevNotice(null);
  };

  const handleContinueWithGoogle = async () => {
    setIsChecking(true);
    setAuthError(null);
    setAuthSuccess(null);
    setDevNotice(null);
    try {
      const result = await startGoogleSignIn();
      if (result.status === 'authenticated') {
        onGoogleAuthenticated(result.identity, result.isNewUser);
      } else if (result.status === 'unconfigured_prototype') {
        setDevNotice(result);
      } else if (result.status === 'error') {
        setAuthError(result.message);
      }
    } finally {
      setIsChecking(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isChecking) return;
    setIsChecking(true);
    setAuthError(null);
    setAuthSuccess(null);
    setDevNotice(null);

    try {
      if (activeTab === 'reset') {
        const res = await sendCustomerPasswordReset(email);
        if (res.ok) {
          setAuthSuccess(res.message);
        } else {
          setAuthError(res.message);
        }
        return;
      }

      const result =
        activeTab === 'signup'
          ? await signUpWithEmail({
              name: fullName,
              email,
              password,
            })
          : await signInWithEmail({
              email,
              password,
            });

      if (result.status === 'authenticated') {
        onGoogleAuthenticated(result.identity, result.isNewUser);
      } else if (result.status === 'unconfigured_prototype') {
        setDevNotice(result);
      } else if (result.status === 'error') {
        setAuthError(result.message);
      }
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-10 flex h-dvh w-full items-center justify-center overflow-hidden bg-[#060D21] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-5">
      {/* IMAGE 2: Approved Creator Studio Background with Camera, Ring Light, Phone, Laptop & Orange-Blue Waves */}
      <img
        src="/assets/aistudio/Studio_Streaming_Setup_with_Curved_Waves_f9114b35.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover object-center"
      />

      {/* IMAGE 1: Approved White Orange-Bordered Login Card */}
      <main
        aria-label="JEENEX LIVE Login"
        className="relative z-10 flex max-h-full w-full max-w-[min(92vw,358px)] flex-col overflow-y-auto overscroll-contain rounded-[24px] border-2 border-[#FF6A00] bg-white/96 px-4 py-[clamp(12px,2.1dvh,20px)] text-[#0A162E] shadow-[0_24px_64px_rgba(2,6,23,0.62),0_0_32px_rgba(255,106,0,0.22)] backdrop-blur-sm sm:max-w-[404px] sm:rounded-[28px] sm:px-6 sm:py-5"
      >
        {/* Top Centered Brand Icon, Wordmark & Tagline Banner */}
        <div className="flex flex-col items-center text-center">
          <img
            src="/jeenex-logo.png"
            alt="JEENEX LIVE Logo"
            className="h-[clamp(44px,6.8dvh,60px)] w-[clamp(44px,6.8dvh,60px)] rounded-2xl object-contain drop-shadow-[0_4px_10px_rgba(15,23,42,0.12)]"
          />

          <div className="mt-[clamp(4px,0.7dvh,8px)] flex items-center justify-center gap-1.5">
            <h1 className="font-display text-[clamp(23px,3.4dvh,30px)] font-bold italic leading-none tracking-tight">
              <span className="text-[#0A162E]">JEENEX </span>
              <span className="text-[#EE2B16]">LIVE</span>
            </h1>
            <LiveBroadcastCamIcon />
          </div>

          <div className="mt-[clamp(4px,0.7dvh,7px)] flex w-full items-center justify-center gap-2">
            <span className="h-[1.5px] max-w-[28px] flex-1 bg-[#FF6A00] sm:max-w-[36px]" aria-hidden="true" />
            <p className="whitespace-nowrap text-[11px] font-bold tracking-tight text-[#0A162E] sm:text-[13px]">
              {activeTab === 'signup'
                ? 'Create Your Creator Studio Account'
                : activeTab === 'reset'
                  ? 'Reset Your Account Password'
                  : 'Multi-Platform Creator & Live Studio'}
            </p>
            <span className="h-[1.5px] max-w-[28px] flex-1 bg-[#FF6A00] sm:max-w-[36px]" aria-hidden="true" />
          </div>

          <div className="mt-[clamp(6px,1dvh,10px)] inline-flex -skew-x-12 items-center justify-center rounded-[5px] border-x-[3px] border-[#FF6A00] bg-gradient-to-r from-[#0A162E] via-[#132548] to-[#0A162E] px-4 py-[clamp(4px,0.7dvh,6px)] shadow-sm sm:px-6">
            <span className="skew-x-12 whitespace-nowrap font-display text-[13.5px] font-bold tracking-tight sm:text-[16px]">
              <span className="text-white">One App. </span>
              <span className="italic text-[#FFC107]">Live Everywhere.</span>
            </span>
          </div>

          {/* Connected Platform Icons Row */}
          <div className="mt-[clamp(7px,1.2dvh,12px)] flex w-full items-center justify-center gap-3 sm:gap-3.5">
            <span className="h-px max-w-[44px] flex-1 bg-slate-300" aria-hidden="true" />
            <div className="flex items-center gap-2.5 sm:gap-3">
              <PlatformIcon platform="youtube" size="sm" />
              <PlatformIcon platform="facebook" size="sm" />
              <PlatformIcon platform="instagram" size="sm" />
            </div>
            <span className="h-px max-w-[44px] flex-1 bg-slate-300" aria-hidden="true" />
          </div>
        </div>

        {/* Continue with Google Button + OR Divider */}
        {activeTab !== 'reset' && (
          <>
            <button
              type="button"
              onClick={() => void handleContinueWithGoogle()}
              disabled={isChecking}
              className="mt-[clamp(9px,1.5dvh,14px)] flex h-[clamp(38px,5.3dvh,44px)] w-full cursor-pointer items-center justify-center gap-2.5 rounded-full border border-slate-200 bg-white px-4 text-[13.5px] font-bold text-[#0F172A] shadow-[0_3px_10px_rgba(15,23,42,0.08)] transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] disabled:opacity-60 sm:text-[15px]"
            >
              <GoogleGLogo />
              <span>Continue with Google</span>
            </button>

            <div className="my-[clamp(6px,1.1dvh,11px)] flex items-center gap-2.5">
              <div className="h-px flex-1 bg-slate-300" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#0A162E]">
                OR
              </span>
              <div className="h-px flex-1 bg-slate-300" />
            </div>
          </>
        )}

        {/* Email / Password Auth Form */}
        <form
          onSubmit={(e) => void handleEmailSubmit(e)}
          className={
            activeTab === 'reset'
              ? 'mt-3 space-y-[clamp(8px,1.2dvh,12px)]'
              : 'space-y-[clamp(7px,1.1dvh,11px)]'
          }
        >
          {activeTab === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="sr-only">
                Full Name or Creator Brand
              </label>
              <div className="relative">
                <User
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
                  aria-hidden="true"
                />
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  required
                  maxLength={100}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Full Name or Creator Brand"
                  className="h-[clamp(38px,5.2dvh,43px)] w-full rounded-xl border border-slate-300 bg-white pl-9.5 pr-3 text-[13.5px] font-medium text-[#0F172A] placeholder:text-slate-600 focus:border-[#FF6A00] focus:outline-none focus:ring-2 focus:ring-[#FF6A00]/20 sm:text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="sr-only">
              Email Address
            </label>
            <div className="relative">
              <Mail
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
                aria-hidden="true"
              />
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email Address"
                className="h-[clamp(38px,5.2dvh,43px)] w-full rounded-xl border border-slate-300 bg-white pl-9.5 pr-3 text-[13.5px] font-medium text-[#0F172A] placeholder:text-slate-600 focus:border-[#FF6A00] focus:outline-none focus:ring-2 focus:ring-[#FF6A00]/20 sm:text-sm"
              />
            </div>
          </div>

          {activeTab !== 'reset' && (
            <div>
              <label htmlFor="auth-password" className="sr-only">
                Password
              </label>
              <div className="relative">
                <Lock
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-600"
                  aria-hidden="true"
                />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={activeTab === 'signup' ? 'new-password' : 'current-password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="h-[clamp(38px,5.2dvh,43px)] w-full rounded-xl border border-slate-300 bg-white pl-9.5 pr-10 text-[13.5px] font-medium text-[#0F172A] placeholder:text-slate-600 focus:border-[#FF6A00] focus:outline-none focus:ring-2 focus:ring-[#FF6A00]/20 sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Keep me signed in + Forgot Password? */}
          {activeTab !== 'reset' && (
            <div className="flex items-center justify-between gap-2 text-[12px] sm:text-[13px]">
              <label className="inline-flex cursor-pointer select-none items-center gap-2 py-0.5 font-semibold text-[#0F172A]">
                <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                  <input
                    type="checkbox"
                    checked={keepSignedIn}
                    onChange={(e) => setKeepSignedIn(e.target.checked)}
                    className="peer h-4 w-4 cursor-pointer appearance-none rounded-[4px] border border-slate-300 bg-white checked:border-[#FF6A00] checked:bg-[#FF6A00] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00]/40"
                  />
                  <Check
                    className="pointer-events-none absolute h-3 w-3 text-white opacity-0 peer-checked:opacity-100"
                    strokeWidth={3}
                    aria-hidden="true"
                  />
                </span>
                <span>Keep me signed in</span>
              </label>

              {activeTab === 'login' && (
                <button
                  type="button"
                  onClick={() => switchTab('reset')}
                  className="cursor-pointer whitespace-nowrap py-0.5 font-bold text-[#0A162E] hover:text-[#FF6A00] hover:underline"
                >
                  Forgot Password?
                </button>
              )}
            </div>
          )}

          {/* Primary Orange Login / Sign Up / Reset Button */}
          <button
            type="submit"
            disabled={isChecking}
            className="flex h-[clamp(40px,5.4dvh,45px)] w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-gradient-to-b from-[#FF7B00] to-[#FF5500] px-5 text-[15px] font-bold text-white shadow-[0_6px_18px_rgba(255,95,0,0.34)] transition-[filter,transform] hover:brightness-105 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] disabled:opacity-60 sm:text-base"
          >
            <span>
              {isChecking
                ? activeTab === 'signup'
                  ? 'Creating Account...'
                  : activeTab === 'reset'
                    ? 'Sending Reset Link...'
                    : 'Signing In...'
                : activeTab === 'signup'
                  ? 'Create Account'
                  : activeTab === 'reset'
                    ? 'Send Reset Link'
                    : 'Login'}
            </span>
            {!isChecking && <ArrowRight className="h-4 w-4 stroke-[2.5]" aria-hidden="true" />}
          </button>

          {/* Sign Up / Back to Login Switch */}
          {activeTab === 'reset' ? (
            <button
              type="button"
              onClick={() => switchTab('login')}
              className="flex h-10 w-full cursor-pointer items-center justify-center rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold text-[#0A162E] hover:bg-slate-100"
            >
              Back to Login
            </button>
          ) : (
            <p className="text-center text-[12px] font-semibold text-[#0A162E] sm:text-[13px]">
              {activeTab === 'login' ? (
                <>
                  New to JEENEX LIVE?{' '}
                  <button
                    type="button"
                    onClick={() => switchTab('signup')}
                    className="cursor-pointer font-bold text-[#FF5E00] hover:underline"
                  >
                    Sign Up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchTab('login')}
                    className="cursor-pointer font-bold text-[#FF5E00] hover:underline"
                  >
                    Login
                  </button>
                </>
              )}
            </p>
          )}
        </form>

        {/* Auth Feedback States */}
        {authSuccess && (
          <div
            role="status"
            className="mt-2.5 flex items-start gap-2 rounded-xl border border-emerald-300 bg-emerald-50 p-2.5 text-left"
          >
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700"
              aria-hidden="true"
            />
            <p className="text-xs font-medium leading-snug text-emerald-950">{authSuccess}</p>
          </div>
        )}

        {authError && (
          <div
            role="alert"
            className="mt-2.5 flex items-start gap-2 rounded-xl border border-rose-300 bg-rose-50 p-2.5 text-left"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-700"
              aria-hidden="true"
            />
            <p className="text-xs font-medium leading-snug text-rose-950">{authError}</p>
          </div>
        )}

        {devNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mt-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-left text-slate-900"
          >
            <div className="flex items-start gap-2">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-display text-xs font-bold text-slate-900">
                  Development Mode · Firebase Auth Not Configured
                </p>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-700">
                  {devNotice.message}
                </p>
              </div>
            </div>

            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={onEnterPrototypePreview}
                className="inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[#FF6A00] px-3 text-xs font-bold text-white hover:brightness-105"
              >
                <span>Open Local Preview</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDevNotice(null)}
                className="inline-flex h-9 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Integrated Credit Footer (Inside Card, Always Visible Without Scroll) */}
        <footer className="mt-[clamp(8px,1.5dvh,14px)] border-t border-slate-200 pt-[clamp(6px,1.2dvh,10px)] text-center">
          <div className="flex items-center justify-center gap-2">
            <span className="h-[1.5px] w-6 bg-[#FF6A00] sm:w-9" aria-hidden="true" />
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#0A162E] sm:text-xs">
              <span>Create by</span>
              <span className="inline-flex -skew-x-12 items-center rounded-[4px] bg-[#0A162E] px-2 py-0.5 text-white">
                <span className="skew-x-12 font-bold italic tracking-wide">JEENEX.TECH</span>
              </span>
            </div>
            <span className="h-[1.5px] w-6 bg-[#FF6A00] sm:w-9" aria-hidden="true" />
          </div>
          <p className="mt-0.5 text-[11px] font-bold text-[#0A162E] sm:mt-1 sm:text-[13px]">
            Develop by Jitendra Govind Goar
          </p>
        </footer>
      </main>
    </div>
  );
}
