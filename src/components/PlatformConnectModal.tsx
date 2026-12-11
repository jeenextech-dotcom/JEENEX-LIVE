import {FormEvent, useState} from 'react';
import {AlertCircle, CheckCircle2, ExternalLink, Loader2, ShieldCheck, X} from 'lucide-react';
import {PlatformAccount, PlatformId} from '../types/app';
import {PlatformIcon} from './BrandLogo';

interface PlatformConnectModalProps {
  platform: PlatformAccount | null;
  onClose: () => void;
  onConfirmConnect: (platformId: PlatformId, accountHandle: string) => void;
  onStartInstagramOAuth?: () => Promise<string | null>;
}

const DEFAULT_HANDLES: Record<PlatformId, string> = {
  youtube: '@JeenexStudio',
  facebook: 'JEENEX Official Page',
  instagram: '@jeenex.live',
};

export function PlatformConnectModal({
  platform,
  onClose,
  onConfirmConnect,
  onStartInstagramOAuth,
}: PlatformConnectModalProps) {
  const [handleInput, setHandleInput] = useState(
    platform ? DEFAULT_HANDLES[platform.id] : ''
  );
  const [isStartingOAuth, setIsStartingOAuth] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);

  if (!platform) return null;

  const isInstagramOAuth = platform.id === 'instagram';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = handleInput.trim() || DEFAULT_HANDLES[platform.id];
    onConfirmConnect(platform.id, cleaned);
  };

  const handleInstagramOAuthClick = async () => {
    if (!onStartInstagramOAuth) {
      setOauthError('Instagram OAuth handler is unavailable.');
      return;
    }
    setOauthError(null);
    setIsStartingOAuth(true);
    try {
      const errorMessage = await onStartInstagramOAuth();
      if (errorMessage) {
        setOauthError(errorMessage);
        setIsStartingOAuth(false);
      }
    } catch (error) {
      setOauthError(
        error instanceof Error
          ? error.message
          : 'Unable to start Instagram authorization.'
      );
      setIsStartingOAuth(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0A1E4D]/60 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div className="w-full max-w-md rounded-t-3xl bg-white p-6 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <PlatformIcon platform={platform.id} size="md" />
            <div>
              <h2
                id="connect-modal-title"
                className="font-display text-lg font-bold text-[#0A1E4D]"
              >
                Connect {platform.name}
              </h2>
              <p className="text-xs text-slate-500">
                {isInstagramOAuth
                  ? 'Official Meta Instagram API with Unified Login'
                  : 'Simulated prototype connection flow'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close connection dialog"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isInstagramOAuth ? (
          <div className="mt-5 space-y-4">
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3.5 text-xs leading-relaxed text-slate-700">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Instagram Professional Account Required
              </div>
              <p className="mt-1">
                You will be redirected to Meta Unified Login to authorize and select your
                Instagram <strong className="font-semibold">Business</strong> or{' '}
                <strong className="font-semibold">Creator</strong> account. Personal
                Instagram accounts cannot publish Reels via the API.
              </p>
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-800">
                Configured Meta Unified Login Permissions:
              </p>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    instagram_basic
                  </code>{' '}
                  — Discover your selected Instagram Business account
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  <code className="font-mono text-[11px] text-slate-800">
                    instagram_content_publish
                  </code>{' '}
                  — Publish scheduled Reels
                </span>
              </div>
            </div>

            {oauthError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <span>{oauthError}</span>
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                disabled={isStartingOAuth}
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleInstagramOAuthClick}
                disabled={isStartingOAuth}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] disabled:opacity-60 cursor-pointer"
              >
                {isStartingOAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting...
                  </>
                ) : (
                  <>
                    Continue with Instagram
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
              <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
                <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
                Prototype Sandbox Notice
              </div>
              <p className="mt-1">
                {`Simulates linking your ${platform.name} broadcast destination without real OAuth or external API calls.`}
              </p>
            </div>

            <div>
              <label
                htmlFor="platform-handle-input"
                className="block text-xs font-semibold text-slate-700"
              >
                {platform.name} Channel or Page Handle
              </label>
              <input
                id="platform-handle-input"
                type="text"
                value={handleInput}
                onChange={(e) => setHandleInput(e.target.value)}
                placeholder={DEFAULT_HANDLES[platform.id]}
                maxLength={48}
                className="mt-1.5 h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 focus:border-[#0D47A1] focus:outline-none"
              />
            </div>

            <div className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs text-slate-600">
              <p className="font-semibold text-slate-800">
                Requested Official Permissions:
              </p>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>Create &amp; manage live broadcasts, videos &amp; Reels</span>
              </div>
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="h-4 w-4 text-[#0D47A1] shrink-0"
                  aria-hidden="true"
                />
                <span>Requires backend OAuth keys before real platform publishing</span>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-11 flex-1 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="h-11 flex-1 rounded-xl bg-[#FF6A00] px-4 text-sm font-semibold text-white hover:bg-[#E65F00] cursor-pointer"
              >
                Confirm Connect
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
