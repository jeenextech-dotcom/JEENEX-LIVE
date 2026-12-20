import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SplashScreen} from '../src/screens/SplashScreen.tsx';

(globalThis as unknown as {React?: typeof React}).React = React;

test('3D Splash Screen renders portrait 9:16 WebGL mount, exact branding copy, CTA, platform markers, and footer credits', () => {
  const html = renderToStaticMarkup(<SplashScreen onContinue={() => undefined} />);

  // Full-height responsive 9:16 portrait stage
  assert.match(html, /h-\[100dvh\]/);
  assert.match(html, /md:aspect-\[9\/16\]/);
  assert.match(html, /Interactive 3D JEENEX LIVE studio splash scene/);

  // Exact required brand copy & footer text
  assert.ok(html.includes('JEENEX LIVE'));
  assert.ok(html.includes('One App.'));
  assert.ok(html.includes('Live Everywhere.'));
  assert.ok(html.includes('Enter Creator Studio'));
  assert.ok(html.includes('Created by'));
  assert.ok(html.includes('JEENEX.TECH'));
  assert.ok(html.includes('Developed by'));
  assert.ok(html.includes('JITENDRA GOVIND GOAR'));

  // Accessible platform markers for 3D YouTube, Facebook, Instagram icons
  assert.ok(html.includes('aria-label="YouTube"'));
  assert.ok(html.includes('aria-label="Facebook"'));
  assert.ok(html.includes('aria-label="Instagram"'));

  // No backdrop-blur over the active WebGL canvas
  assert.doesNotMatch(html, /backdrop-blur/);
});

test('3D Splash Screen uses real Three.js procedural scene modules with cleanup and reduced-motion support', () => {
  const sceneSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/splash3d/buildSplashScene.ts'),
    'utf8'
  );
  const texSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/splash3d/splashTextures.ts'),
    'utf8'
  );

  // Real 3D geometry & PBR environment reflections
  assert.ok(sceneSrc.includes('RoomEnvironment'));
  assert.ok(sceneSrc.includes('ExtrudeGeometry'));
  assert.ok(sceneSrc.includes('LatheGeometry'));
  assert.ok(sceneSrc.includes('TubeGeometry'));
  assert.ok(sceneSrc.includes('InstancedMesh'));
  assert.ok(sceneSrc.includes('SRGBColorSpace'));
  assert.ok(sceneSrc.includes('ACESFilmicToneMapping'));
  assert.ok(sceneSrc.includes('detectSoftwareGl'));
  assert.ok(sceneSrc.includes('prefers-reduced-motion: reduce'));
  assert.ok(sceneSrc.includes('webglcontextlost'));
  assert.ok(sceneSrc.includes('renderer.dispose()'));

  // Exact original JEENEX "J" logo asset loaded inside the 3D central badge
  assert.ok(sceneSrc.includes('/jeenex-logo.png'));
  assert.ok(sceneSrc.includes('TextureLoader'));
  assert.ok(sceneSrc.includes('pedestalFloorGlow'));

  // Procedural canvas textures
  assert.ok(texSrc.includes('createPedestalFloorGlowTexture'));
  assert.ok(texSrc.includes('createJeenexWordmarkTexture'));
  assert.ok(texSrc.includes('createLiveBadgeLabelTexture'));
  assert.ok(texSrc.includes('createInstagramGradientTexture'));
  assert.ok(texSrc.includes('createLedGridTexture'));
  assert.ok(texSrc.includes('createCameraLiveScreenTexture'));
});
