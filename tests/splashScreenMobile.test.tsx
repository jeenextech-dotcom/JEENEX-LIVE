import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SplashScreen} from '../src/screens/SplashScreen.tsx';

(globalThis as unknown as {React?: typeof React}).React = React;

const APPROVED_SPLASH_PATH =
  '/assets/aistudio/a_detailed_3d_neon_glossy_promotional_app_splash_p_7791609c.png';

test('Splash Screen renders the exact approved 9:16 reference image with no cropping or color overlays', () => {
  const html = renderToStaticMarkup(<SplashScreen onContinue={() => undefined} />);

  // Full-height portrait 9:16 container matching the approved reference image
  assert.match(html, /h-\[100dvh\]/);
  assert.match(html, /aspect-\[9\/16\]/);
  assert.ok(html.includes(`src="${APPROVED_SPLASH_PATH}"`));
  assert.ok(html.includes('object-contain'));

  // Exact accessible interactive button and brand copy
  assert.ok(html.includes('aria-label="Enter Creator Studio"'));
  assert.ok(html.includes('JEENEX LIVE'));
  assert.ok(html.includes('One App. Live Everywhere.'));
  assert.ok(html.includes('Created by JEENEX.TECH'));
  assert.ok(html.includes('Developed by JITENDRA GOVIND GOAR'));
  assert.ok(html.includes('aria-label="YouTube"'));
  assert.ok(html.includes('aria-label="Facebook"'));
  assert.ok(html.includes('aria-label="Instagram"'));

  // No Three.js canvas replacement, no blur, no vignette, no opacity dimming
  assert.doesNotMatch(html, /backdrop-blur/);
  assert.doesNotMatch(html, /<canvas/i);
  assert.doesNotMatch(html, /linear-gradient/);
});

test('Approved splash reference image file exists inside public/assets/aistudio', () => {
  const filePath = path.resolve(process.cwd(), `public${APPROVED_SPLASH_PATH}`);
  assert.ok(fs.existsSync(filePath));
  const stats = fs.statSync(filePath);
  assert.ok(stats.size > 100_000);
});
