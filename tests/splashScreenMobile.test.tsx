import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SplashScreen} from '../src/screens/SplashScreen.tsx';

(globalThis as unknown as {React?: typeof React}).React = React;

test('Mobile Welcome Screen renders approved studio background, original logo, copy, CTA, footer, and desktop fallback', () => {
  const html = renderToStaticMarkup(<SplashScreen onContinue={() => undefined} />);

  // Mobile (< md) and Desktop (>= md) containers coexist cleanly
  assert.match(html, /class="[^"]*\bflex md:hidden\b[^"]*\bh-\[100dvh\]/);
  assert.match(html, /class="[^"]*\bhidden md:flex\b[^"]*\bmin-h-screen\b/);

  // Approved Reference Image 2 studio background & original JEENEX logo
  assert.ok(html.includes('/assets/aistudio/Neon_Live_Broadcast_Studio_Template_a90a8d5f.png'));
  assert.ok(html.includes('/jeenex-logo.png'));

  // Exact required brand copy & footer text
  assert.ok(html.includes('JEENEX '));
  assert.ok(html.includes('LIVE'));
  assert.ok(html.includes('One App.'));
  assert.ok(html.includes('Live Everywhere.'));
  assert.ok(html.includes('Enter Creator Studio'));
  assert.ok(html.includes('Created by'));
  assert.ok(html.includes('JEENEX.TECH'));
  assert.ok(html.includes('Developed by'));
  assert.ok(html.includes('JITENDRA GOVIND GOAR'));

  // Platform icons
  assert.ok(html.includes('aria-label="YouTube"'));
  assert.ok(html.includes('aria-label="Facebook"'));
  assert.ok(html.includes('aria-label="Instagram"'));

  // Continuous GPU lighting overlay classes
  for (const cls of [
    'welcome-edge-wave-left',
    'welcome-edge-wave-right',
    'welcome-trail-blue',
    'welcome-trail-orange',
    'welcome-led-pulse',
    'welcome-equip-glint-left',
    'welcome-equip-glint-right',
    'welcome-stage-orbit',
    'welcome-halo-pulse',
    'welcome-cta-shimmer',
  ]) {
    assert.ok(html.includes(cls), `Missing expected lighting class: ${cls}`);
  }
});

test('Public assets referenced by Mobile Welcome Screen exist on disk and keyframes exist in index.css', () => {
  const bgPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/Neon_Live_Broadcast_Studio_Template_a90a8d5f.png'
  );
  const logoPath = path.resolve(process.cwd(), 'public/jeenex-logo.png');
  const cssPath = path.resolve(process.cwd(), 'src/index.css');

  assert.equal(fs.existsSync(bgPath), true);
  assert.equal(fs.existsSync(logoPath), true);

  const css = fs.readFileSync(cssPath, 'utf8');
  for (const keyframe of [
    '@keyframes welcomeTrailBlue',
    '@keyframes welcomeTrailOrange',
    '@keyframes welcomeLedPulse',
    '@keyframes welcomeEquipGlint',
    '@keyframes welcomeEdgeWave',
    '@keyframes welcomeStageOrbit',
    '@keyframes welcomeHaloPulse',
    '@keyframes welcomeCtaShimmer',
    '@media (prefers-reduced-motion: reduce)',
  ]) {
    assert.ok(css.includes(keyframe), `Missing CSS rule: ${keyframe}`);
  }
});
