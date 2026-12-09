import {FormEvent, useState} from 'react';
import {CheckCircle2, ShieldCheck, X} from 'lucide-react';
import {PlatformAccount, PlatformId} from '../types/app';
import {PlatformIcon} from './BrandLogo';

interface PlatformConnectModalProps {
  platform: PlatformAccount | null;
  onClose: () => void;
  onConfirmConnect: (platformId: PlatformId, accountHandle: string) => void;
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
}: PlatformConnectModalProps) {
  const [handleInput, setHandleInput] = useState(
    platform ? DEFAULT_HANDLES[platform.id] : ''
  );

  if (!platform) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = handleInput.trim() || DEFAULT_HANDLES[platform.id];
    onConfirmConnect(platform.id, cleaned);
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
                Simulated prototype connection flow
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

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-600">
            <div className="flex items-center gap-2 font-semibold text-[#0A1E4D]">
              <ShieldCheck className="h-4 w-4 text-[#0D47A1]" aria-hidden="true" />
              Prototype Sandbox Notice
            </div>
            <p className="mt-1">
              {platform.id === 'instagram'
                ? 'Simulates linking an Instagram Professional account. Real Instagram Live integration is subject to official API access and eligibility in a future release.'
                : `Simulates linking your ${platform.name} broadcast destination without real OAuth or external API calls.`}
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
            <p className="font-semibold text-slate-800">Requested Official Permissions:</p>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[#0D47A1] shrink-0" aria-hidden="true" />
              <span>Create &amp; manage live broadcasts, videos &amp; Reels</span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[#0D47A1] shrink-0" aria-hidden="true" />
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
      </div>
    </div>
  );
}
