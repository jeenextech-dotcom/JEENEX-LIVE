import {useState} from 'react';
import {AlertCircle, ArrowRight, ShieldCheck} from 'lucide-react';
import {JeenexLogo} from '../components/BrandLogo';
import {
  GoogleAuthStartResult,
  startGoogleSignIn,
} from '../services/googleAuthService';
import {GoogleIdentityProfile} from '../types/app';

interface AuthScreenProps {
  onGoogleAuthenticated: (identity: GoogleIdentityProfile, isNewUser: boolean) => void;
  onEnterPrototypePreview: () => void;
}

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
  const [isChecking, setIsChecking] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [devNotice, setDevNotice] = useState<
    Extract<GoogleAuthStartResult, {status: 'unconfigured_prototype'}> | null
  >(null);

  const handleContinueWithGoogle = async () => {
    setIsChecking(true);
    setAuthError(null);
    setDevNotice(null);
    try {
      const result = await startGoogleSignIn();
      if (result.status === 'authenticated') {
        onGoogleAuthenticated(result.identity, result.isNewUser);
      } else if (result.status === 'unconfigured_prototype') {
        setDevNotice(result);
      } else {
        setAuthError(result.message);
      }
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-between bg-gradient-to-b from-[#0A1E4D] via-[#0B2560] to-[#09183D] px-4 py-8 sm:px-6">
      <div className="mt-4">
        <JeenexLogo size="md" showTagline />
      </div>

      <main className="my-8 w-full max-w-md rounded-2xl border border-white/10 bg-white p-6 shadow-2xl sm:p-8">
        <div className="text-center">
          <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-[#FF6A00]" aria-hidden="true" />
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#0A1E4D]">
            Welcome to JEENEX LIVE
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Sign in to access your broadcast studio, schedules, and stream history.
          </p>
        </div>

        <div className="mt-7">
          <button
            type="button"
            onClick={() => void handleContinueWithGoogle()}
            disabled={isChecking}
            className="flex h-12 w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white px-5 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:border-slate-400 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FF6A00] disabled:opacity-60 cursor-pointer"
          >
            <GoogleGLogo />
            <span>{isChecking ? 'Signing in with Google...' : 'Continue with Google'}</span>
          </button>

          <p className="mt-3.5 flex items-center justify-center gap-1.5 text-center text-xs font-medium text-slate-500">
            <ShieldCheck className="h-4 w-4 text-[#0A1E4D] shrink-0" aria-hidden="true" />
            <span>Secure sign-in with your Google Account.</span>
          </p>
        </div>

        {authError && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#E53935]/25 bg-[#E53935]/5 p-3.5 text-left"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]"
              aria-hidden="true"
            />
            <p className="text-xs leading-relaxed text-slate-700">{authError}</p>
          </div>
        )}

        {/* Honest Development / Prototype State when Firebase Web config is not yet set */}
        {devNotice && (
          <div
            role="status"
            aria-live="polite"
            className="mt-6 rounded-2xl border border-[#E53935]/25 bg-slate-50 p-4 text-left"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle
                className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="font-display text-sm font-bold text-[#0A1E4D]">
                  Development Mode · Google OAuth Not Configured
                </p>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">
                  {devNotice.message}
                </p>
              </div>
            </div>

            <ul className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-[11px] leading-relaxed text-slate-600">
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
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#FF6A00] px-4 text-xs font-bold text-white transition-colors hover:bg-[#E65F00] cursor-pointer"
              >
                <span>Open Prototype Preview</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setDevNotice(null)}
                className="inline-flex h-11 items-center justify-center rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
      </main>

      <footer className="text-center">
        <p className="text-xs font-medium text-slate-300">
          A <span className="font-semibold text-white">JEENEX.TECH</span> Product
        </p>
      </footer>
    </div>
  );
}
