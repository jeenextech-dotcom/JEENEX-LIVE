import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DEFAULT_PLATFORMS, DEFAULT_STUDIO_CONFIG} from '../src/data/seedData.ts';
import {LiveStudioScreen} from '../src/screens/LiveStudioScreen.tsx';

const liveStudioSrc = fs.readFileSync(
  path.join(process.cwd(), 'src/screens/LiveStudioScreen.tsx'),
  'utf8'
);

test('Live confirmation modal portals above AppShell navigation with z-[70]', () => {
  const appShellSrc = fs.readFileSync(
    path.join(process.cwd(), 'src/components/AppShell.tsx'),
    'utf8'
  );
  assert.match(appShellSrc, /<main className=\{`relative z-10/);
  assert.match(appShellSrc, /<nav[\s\S]*?z-30/);

  assert.match(liveStudioSrc, /import \{createPortal\} from 'react-dom';/);
  assert.match(
    liveStudioSrc,
    /confirmOpen &&\s*typeof document !== 'undefined' &&\s*createPortal\(/
  );
  assert.match(liveStudioSrc, /fixed inset-0 z-\[70\]/);
  assert.match(liveStudioSrc, /document\.body\s*\)/);
});

test('Live confirmation modal clears bottom navigation in both Portrait and Landscape with max-h-full, scrollable body, sticky buttons, and safe areas', () => {
  // Explicit bottom navigation clearance in BOTH portrait and landscape on <1024px (lg:hidden nav)
  assert.match(
    liveStudioSrc,
    /pb-\[calc\(76px\+env\(safe-area-inset-bottom\)\+0\.75rem\)\]/
  );
  assert.match(
    liveStudioSrc,
    /max-lg:landscape:pb-\[calc\(76px\+env\(safe-area-inset-bottom\)\+0\.5rem\)\]/
  );
  assert.match(liveStudioSrc, /lg:pb-4/);

  // Card bounded directly to overlay content box (works reliably across Android WebView rotations)
  assert.match(liveStudioSrc, /studio-glass flex max-h-full min-h-0 w-full/);
  assert.match(liveStudioSrc, /max-lg:landscape:items-center/);
  assert.match(liveStudioSrc, /max-lg:landscape:max-w-xl/);
  assert.match(liveStudioSrc, /env\(safe-area-inset-top\)/);
  assert.match(liveStudioSrc, /env\(safe-area-inset-bottom\)/);
  assert.match(liveStudioSrc, /env\(safe-area-inset-left\)/);
  assert.match(liveStudioSrc, /env\(safe-area-inset-right\)/);
  assert.match(
    liveStudioSrc,
    /min-h-0 flex-1 overflow-y-auto overscroll-contain/
  );
  assert.match(
    liveStudioSrc,
    /shrink-0 flex items-center gap-2\.5 border-t border-\[#E2E8F0\] bg-white/
  );

  // Confirm BOTH action buttons (Review Setup and Start Live) sit inside the sticky footer after the scrollable region
  const scrollableIdx = liveStudioSrc.indexOf('overflow-y-auto overscroll-contain');
  const footerIdx = liveStudioSrc.indexOf('Sticky Action Footer');
  const reviewSetupIdx = liveStudioSrc.indexOf('Review Setup');
  const startLiveIdx = liveStudioSrc.indexOf("'Start Live'");
  assert.ok(scrollableIdx > 0);
  assert.ok(footerIdx > scrollableIdx);
  assert.ok(reviewSetupIdx > footerIdx);
  assert.ok(startLiveIdx > footerIdx);

  // Background body scroll lock while modal is open
  assert.match(liveStudioSrc, /document\.body\.style\.overflow = 'hidden'/);
});

test('Central Dual Format LIVE framing label is clearly non-interactive and distinct from Start Live button', () => {
  // Confirm the framing overlay LIVE badge is not styled like a solid red clickable pill button
  assert.doesNotMatch(
    liveStudioSrc,
    /rounded-full bg-\[#E53935\][^>]*>\s*LIVE\s*</
  );
  assert.match(
    liveStudioSrc,
    /aria-hidden="true"\s+className="select-none rounded border border-white\/40 bg-\[#040B1D\]\/75[\s\S]*?>\s*LIVE\s*<\/span>/
  );
  // Real Start Live button stays a real button with Radio icon
  assert.match(liveStudioSrc, /onClick=\{\(\) => void handleConfirmGoLive\(\)\}/);
  assert.match(liveStudioSrc, /\{isStarting \? 'Starting Live\.\.\.' : 'Start Live'\}/);
});

test('LiveStudioScreen preserves portrait SSR rendering cleanly when confirmation modal is closed', () => {
  const html = renderToStaticMarkup(
    <LiveStudioScreen
      config={{...DEFAULT_STUDIO_CONFIG, aspectRatio: '9:16'}}
      platforms={DEFAULT_PLATFORMS}
      mediaStream={null}
      cameraError={null}
      isAcquiringCamera={false}
      eligibility={null}
      isCheckingEligibility={false}
      isGoogleSignedIn={true}
      onRetryCamera={() => {}}
      onRefreshEligibility={() => {}}
      onUpdateConfig={() => {}}
      onOpenConnectFlow={() => {}}
      onStartLiveConfirmed={async () => null}
    />
  );

  assert.match(html, /Live <span class="text-\[#FFB020\]">Studio<\/span>/);
  assert.match(html, /Go Live to Selected Platforms/);
  assert.doesNotMatch(html, /id="start-live-modal-title"/);
});
