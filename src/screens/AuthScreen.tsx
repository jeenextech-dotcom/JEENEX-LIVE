import {FormEvent, useState} from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  User,
} from 'lucide-react';
import {JeenexLogo, PlatformIcon} from '../components/BrandLogo';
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
      width="20"
      height="20"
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
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden studio-canvas px-4 py-6 text-slate-100 sm:px-6 lg:px-10">
      {/* Studio Backdrop Photography + Warm/Cool Broadcast Lighting */}
      <img
        src="/src/assets/images/broadcast_talk_desk_1796795143829.jpg"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-35"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_15%_45%,rgba(255,106,0,0.22),transparent_42%),radial-gradient(circle_at_85%_35%,rgba(0,198,255,0.24),transparent_45%),linear-gradient(180deg,rgba(4,11,29,0.78)_0%,rgba(4,11,29,0.88)_100%)]"
        aria-hidden="true"
      />

      {/* Desktop Right Studio Monitor Accent (flanking visual matching Reference 1) */}
      <aside
        aria-hidden="true"
        className="pointer-events-none absolute right-6 top-1/2 hidden -translate-y-1/2 xl:block w-56 rounded-2xl border border-cyan-400/25 bg-[#050E26]/85 p-4 text-center shadow-[0_20px_50px_rgba(0,153,255,0.22)] backdrop-blur-md"
      >
        <div className="flex items-center justify-center gap-2.5">
          <PlatformIcon platform="youtube" size="sm" />
          <PlatformIcon platform="facebook" size="sm" />
          <PlatformIcon platform="instagram" size="sm" />
        </div>
        <p className="mt-3 font-display text-base font-bold text-white">Go Live</p>
        <p className="mt-0.5 text-xs font-medium text-slate-300">
          Upload · Publish Everywhere
        </p>
        <div className="mt-3 h-1 w-full rounded-full bg-gradient-to-r from-[#FF6A00] via-cyan-400 to-[#0D6EFD] opacity-75" />
      </aside>

      {/* Primary Neon-Bordered Studio Auth Card (Desktop & Mobile) */}
      <main className="auth-neon-card relative z-10 w-full max-w-[450px] rounded-3xl px-5 py-6 sm:px-8 sm:py-7">
        {/* Top Centered Brand Lockup */}
        <div className="flex flex-col items-center text-center">
          <JeenexLogo size="md" />
          <p className="mt-2.5 text-xs font-medium text-slate-300 sm:text-sm">
            Multi-Platform Creator &amp; Live Studio
          </p>
          <h1 className="mt-1 font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
            {activeTab === 'signup' ? (
              <>
                Create Your <span className="text-[#FF7A18]">Studio Account</span>
              </>
            ) : activeTab === 'reset' ? (
              <>
                Reset Your <span className="text-cyan-300">Password</span>
              </>
            ) : (
              <>
                One App. <span className="text-[#FF7A18]">Live Everywhere.</span>
              </>
            )}
          </h1>
        </div>

        {/* Crisp White Google Sign-In Button + OR Divider */}
        {activeTab !== 'reset' && (
          <>
            <button
              type="button"
              onClick={() => void handleContinueWithGoogle()}
              disabled={isChecking}
              className="mt-5 flex h-11 w-full items-center justify-center gap-3 rounded-xl bg-white px-5 text-sm font-bold text-slate-900 shadow-[0_8px_24px_rgba(255,255,255,0.14)] transition-transform hover:-translate-y-0.5 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:opacity-60 cursor-pointer"
            >
              <GoogleGLogo />
              <span>Continue with Google</span>
            </button>

            <div className="my-4 flex items-center gap-3">
              <div className="h-px flex-1 bg-white/15" />
              <span className="text-[11px] font-bold uppercase tracking-widest text-slate-400">
                OR
              </span>
              <div className="h-px flex-1 bg-white/15" />
            </div>
          </>
        )}

        <form onSubmit={(e) => void handleEmailSubmit(e)} className="mt-3 space-y-3">
          {activeTab === 'signup' && (
            <div>
              <label htmlFor="auth-name" className="sr-only">
                Full Name or Creator Brand
              </label>
              <div className="relative">
                <User
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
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
                  className="studio-input h-11 w-full rounded-xl pl-10 pr-3.5 text-sm"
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
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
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
                className="studio-input h-11 w-full rounded-xl pl-10 pr-3.5 text-sm"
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
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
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
                  className="studio-input h-11 w-full rounded-xl pl-10 pr-10 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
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

          {/* Keep me signed in + Forgot Password row */}
          {activeTab !== 'reset' && (
            <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={keepSignedIn}
                  onChange={(e) => setKeepSignedIn(e.target.checked)}
                  className="h-4 w-4 rounded border-cyan-400/40 bg-[#040B1D] accent-[#FF6A00] cursor-pointer"
                />
                <span>Keep me signed in</span>
              </label>

              {activeTab === 'login' && (
                <button
                  type="button"
                  onClick={() => switchTab('reset')}
                  className="font-semibold text-cyan-300 hover:text-cyan-200 hover:underline cursor-pointer"
                >
                  <span className="hidden sm:inline">Forgot Password?</span>
                  <span className="sm:hidden">Forgot?</span>
                </button>
              )}
            </div>
          )}

          {/* Primary Orange CTA */}
          <button
            type="submit"
            disabled={isChecking}
            className="btn-studio-orange flex h-11 w-full items-center justify-center rounded-xl px-5 text-sm font-bold disabled:opacity-60 cursor-pointer"
          >
            {isChecking ? (
              activeTab === 'signup' ? (
                'Creating Account...'
              ) : activeTab === 'reset' ? (
                'Sending Reset Link...'
              ) : (
                'Signing In...'
              )
            ) : activeTab === 'signup' ? (
              'Create Studio Account'
            ) : activeTab === 'reset' ? (
              'Send Password Reset Link'
            ) : (
              <>
                <span className="hidden sm:inline">Login to Creator Studio</span>
                <span className="sm:hidden">Login</span>
              </>
            )}
          </button>

          {/* Bottom Switch Action */}
          {activeTab === 'reset' ? (
            <button
              type="button"
              onClick={() => switchTab('login')}
              className="flex h-10 w-full items-center justify-center rounded-xl border border-white/15 bg-white/5 text-xs font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
            >
              Back to Login
            </button>
          ) : (
            <p className="pt-1 text-center text-xs text-slate-300">
              {activeTab === 'login' ? (
                <>
                  <span className="hidden sm:inline">Don&apos;t have an account? </span>
                  <span className="sm:hidden">New to JEENEX LIVE? </span>
                  <button
                    type="button"
                    onClick={() => switchTab('signup')}
                    className="font-bold text-[#FF7A18] hover:underline cursor-pointer"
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
                    className="font-bold text-[#FF7A18] hover:underline cursor-pointer"
                  >
                    Login
                  </button>
                </>
              )}
            </p>
          )}
        </form>

        {authSuccess && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 p-3.5 text-left"
          >
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
              aria-hidden="true"
            />
            <p className="text-xs leading-relaxed text-emerald-100">{authSuccess}</p>
          </div>
        )}

        {authError && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#E53935]/45 bg-[#E53935]/15 p-3.5 text-left"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-rose-400"
              aria-hidden="true"
            />
            <p className="text-xs leading-relaxed text-rose-100">{authError}</p>
          </div>
        )}

        {devNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-2xl border border-amber-400/30 bg-[#040B1D]/85 p-4 text-left"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-white">
                  Development Mode · Firebase Auth Not Configured
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  {devNotice.message}
                </p>
              </div>
            </div>

            <ul className="mt-3 space-y-1.5 border-t border-white/10 pt-3 text-[11px] leading-relaxed text-slate-300">
              {devNotice.requiredSetup.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#FF6A00]" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={onEnterPrototypePreview}
                className="btn-studio-orange inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-bold cursor-pointer"
              >
                <span>Open Local Preview</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDevNotice(null)}
                className="inline-flex h-10 items-center justify-center rounded-xl border border-white/15 bg-white/5 px-4 text-xs font-semibold text-slate-200 hover:bg-white/10 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Official Credit Footer Integrated Inside Card Bottom (Reference 1) */}
        <footer className="mt-6 border-t border-white/10 pt-4 text-center">
          <p className="hidden sm:block text-[11px] font-medium text-slate-300">
            Created by <span className="font-bold text-white">JEENEX.TECH</span>
            <span className="mx-2 text-slate-500">|</span>
            Developed by <span className="font-bold text-white">JITENDRA GOVIND GOAR</span>
          </p>
          <div className="sm:hidden space-y-0.5 text-[11px] font-medium text-slate-300">
            <p>
              Created by <span className="font-bold text-white">JEENEX.TECH</span>
            </p>
            <p>
              Developed by <span className="font-bold text-white">JITENDRA GOVIND GOAR</span>
            </p>
          </div>
        </footer>
      </main>
    </div>
  );
}
