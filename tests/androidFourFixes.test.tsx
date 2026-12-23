import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  isValidFirebaseAuthDomain,
  normalizeFirebaseAuthDomain,
} from '../src/services/firebaseClient';
import {normalizeSafeAvatarUrl, SafeAvatarImg} from '../src/components/SafeAvatarImg';

const ROOT = process.cwd();

test('normalizeFirebaseAuthDomain cleans protocol, quotes, trailing slashes, and paths', () => {
  assert.equal(
    normalizeFirebaseAuthDomain('  "https://jeenex-live.firebaseapp.com/__/auth/handler"  '),
    'jeenex-live.firebaseapp.com'
  );
  assert.equal(
    normalizeFirebaseAuthDomain('http://my-app.web.app/'),
    'my-app.web.app'
  );
  assert.equal(
    normalizeFirebaseAuthDomain("'jeenex-live.firebaseapp.com.'"),
    'jeenex-live.firebaseapp.com'
  );
  assert.equal(normalizeFirebaseAuthDomain('   '), '');
});

test('isValidFirebaseAuthDomain accepts bare hostnames and rejects malformed values', () => {
  assert.equal(isValidFirebaseAuthDomain('jeenex-live.firebaseapp.com'), true);
  assert.equal(isValidFirebaseAuthDomain('custom.auth.domain'), true);
  assert.equal(isValidFirebaseAuthDomain(''), false);
  assert.equal(isValidFirebaseAuthDomain('https://jeenex-live.firebaseapp.com'), false);
  assert.equal(isValidFirebaseAuthDomain('jeenex live.firebaseapp.com'), false);
  assert.equal(isValidFirebaseAuthDomain('localhost'), false);
  assert.equal(isValidFirebaseAuthDomain('jeenex-live..firebaseapp.com'), false);
});

test('normalizeSafeAvatarUrl accepts safe sources and upgrades known avatar CDNs to HTTPS', () => {
  assert.equal(
    normalizeSafeAvatarUrl('http://graph.facebook.com/12345/picture?type=large'),
    'https://graph.facebook.com/12345/picture?type=large'
  );
  assert.equal(
    normalizeSafeAvatarUrl('http://scontent.xx.fbcdn.net/v/t1.0-1/avatar.jpg'),
    'https://scontent.xx.fbcdn.net/v/t1.0-1/avatar.jpg'
  );
  assert.equal(
    normalizeSafeAvatarUrl('https://platform-lookaside.fbsbx.com/platform/profilepic/?asid=123'),
    'https://platform-lookaside.fbsbx.com/platform/profilepic/?asid=123'
  );
  assert.equal(
    normalizeSafeAvatarUrl('http://untrusted.example.com/pic.jpg'),
    null
  );
  assert.equal(normalizeSafeAvatarUrl('javascript:alert(1)'), null);
  assert.equal(normalizeSafeAvatarUrl('   '), null);
  assert.equal(normalizeSafeAvatarUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
});

test('SafeAvatarImg renders fallback cleanly for missing/blocked URLs and preloads valid HTTPS URLs', () => {
  const missingHtml = renderToStaticMarkup(
    <SafeAvatarImg
      src={null}
      alt="Facebook Page"
      className="h-10 w-10"
      fallback={<span data-testid="fb-fallback">FB</span>}
    />
  );
  assert.match(missingHtml, /data-testid="fb-fallback"/);
  assert.doesNotMatch(missingHtml, /<img/);

  const validHtml = renderToStaticMarkup(
    <SafeAvatarImg
      src="https://graph.facebook.com/12345/picture?type=large"
      alt="Facebook Page"
      className="h-10 w-10"
      fallback={<span data-testid="fb-fallback">FB</span>}
    />
  );
  assert.match(validHtml, /data-testid="fb-fallback"/);
  assert.match(validHtml, /referrerPolicy="no-referrer"/);
  assert.match(validHtml, /loading="eager"/);
  assert.match(validHtml, /class="hidden"/);
});

test('Android styles.xml removes splash drawable from theme and defines light picker dialogs', () => {
  const stylesXml = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/res/values/styles.xml'),
    'utf8'
  );
  assert.doesNotMatch(stylesXml, /android:background">@drawable\/splash/);
  assert.match(stylesXml, /android:datePickerDialogTheme">@style\/AppDatePickerDialogTheme/);
  assert.match(stylesXml, /android:timePickerDialogTheme">@style\/AppTimePickerDialogTheme/);
  assert.match(stylesXml, /name="AppDatePickerWidgetStyle"/);
  assert.match(stylesXml, /name="android:datePickerMode">calendar</);
  assert.match(stylesXml, /name="AppTimePickerWidgetStyle"/);
  assert.match(stylesXml, /name="android:timePickerMode">clock</);
  assert.match(stylesXml, /name="android:windowBackground">@android:color\/white</);
});

test('MainActivity strips embedded WebView markers in OAuth popup and flushes cookies', () => {
  const mainActivity = fs.readFileSync(
    path.join(ROOT, 'android/app/src/main/java/tech/jeenex/live/MainActivity.java'),
    'utf8'
  );
  assert.match(mainActivity, /buildAuthPopupUserAgent/);
  assert.match(mainActivity, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(mainActivity, /CookieManager\.getInstance\(\)\.flush\(\)/);
});

test('Global CSS sets color-scheme: light on date and time inputs', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  assert.match(css, /input\[type='date'\],\s*input\[type='time'\]\s*\{\s*color-scheme:\s*light;/);
});

test('GitHub Actions Android workflow validates Firebase web config secrets', () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, '.github/workflows/build-android-apk.yml'),
    'utf8'
  );
  assert.match(workflow, /Validate Firebase web config secrets/);
  assert.match(workflow, /VITE_FIREBASE_AUTH_DOMAIN/);
  assert.match(workflow, /VITE_FIREBASE_API_KEY/);
  assert.match(workflow, /VITE_FIREBASE_PROJECT_ID/);
  assert.match(workflow, /VITE_FIREBASE_APP_ID/);
});
