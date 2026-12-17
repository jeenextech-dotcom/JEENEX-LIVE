import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ShortsUploadScreen} from '../src/screens/ShortsUploadScreen.tsx';
import {VideoUploadScreen} from '../src/screens/VideoUploadScreen.tsx';
import {validatePublishingClient} from '../src/services/mediaValidationService.ts';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  YouTubeContentPayload,
} from '../src/types/publishing.ts';
import {
  applyCommonDetailsCopyAll,
  mergePendingTags,
  truncateYouTubeTitle,
  YOUTUBE_TITLE_MAX_CHARS,
} from '../src/utils/uploadFormCopyAll.ts';

(globalThis as unknown as {React?: typeof React}).React = React;

function buildPlatforms(connected = true): Record<PlatformId, PlatformAccount> {
  return {
    youtube: {
      id: 'youtube',
      name: 'YouTube',
      accountId: 'yt-chan-1',
      accountHandle: '@JeenexLive',
      status: connected ? 'connected' : 'disconnected',
      scopes: ['https://www.googleapis.com/auth/youtube.upload'],
    },
    facebook: {
      id: 'facebook',
      name: 'Facebook',
      accountId: 'fb-page-1',
      accountHandle: 'JEENEX TECH',
      status: connected ? 'connected' : 'disconnected',
      scopes: ['pages_manage_posts', 'pages_read_engagement', 'pages_show_list'],
    },
    instagram: {
      id: 'instagram',
      name: 'Instagram',
      accountId: 'ig-acct-1',
      accountHandle: '@jeenex.live',
      status: connected ? 'connected' : 'disconnected',
      scopes: ['instagram_business_content_publish'],
    },
  };
}

const baseYouTube: YouTubeContentPayload = {
  enabled: true,
  title: '',
  description: '',
  hashtags: [],
  tags: [],
  privacy: 'public',
};

const baseFacebook: FacebookContentPayload = {
  enabled: true,
  title: '',
  caption: '',
  hashtags: [],
  publishingType: 'video',
};

const baseInstagram: InstagramContentPayload = {
  enabled: true,
  caption: '',
  hashtags: [],
  shareToFeed: true,
};

test('Common Title Copy All puts first 100 CHARACTERS on YouTube and full title verbatim on Facebook and Instagram', () => {
  const titleOver100Chars =
    'Paneer ki Desi Dhaba Style Masala Recipe With Homemade Spices and Butter Gravy Step by Step Tutorial For Beginners in Hindi Special 2026 Edition';
  assert.equal(titleOver100Chars.length, 144);
  assert.ok(titleOver100Chars.split(' ').length < 100);

  const commonDescription = 'Homemade paneer curry step-by-step recipe #Paneer #DesiFood';
  const commonTags = ['Paneer Recipe', 'Healthy Recipe', 'Desi Food'];

  const copied = applyCommonDetailsCopyAll({
    commonTitle: titleOver100Chars,
    commonDescription,
    commonTags,
    youtube: baseYouTube,
    facebook: baseFacebook,
    instagram: baseInstagram,
  });

  // YouTube receives strictly first 100 characters (not words)
  assert.equal(copied.youtube.title.length, YOUTUBE_TITLE_MAX_CHARS);
  assert.equal(copied.youtube.title, titleOver100Chars.slice(0, 100));
  assert.equal(truncateYouTubeTitle(titleOver100Chars).length, 100);

  // Facebook & Instagram receive complete Common Title without truncation
  assert.equal(copied.facebook.title, titleOver100Chars);
  assert.equal(copied.facebook.title?.length, 144);
  assert.equal(copied.instagram.caption, titleOver100Chars);
  assert.equal(copied.instagram.caption.length, 144);

  // Description & tags copy cleanly to YouTube without altering content
  assert.equal(copied.youtube.description, commonDescription);
  assert.deepEqual(copied.youtube.tags, commonTags);
});

test('Common Tags mergePendingTags appends comma-separated pending input and deduplicates case-insensitively', () => {
  const merged = mergePendingTags(['Paneer Recipe', 'Quick'], 'quick, Desi Food, Spicy Curry');
  assert.deepEqual(merged, ['Paneer Recipe', 'Quick', 'Desi Food', 'Spicy Curry']);
});

test('validatePublishingClient enforces 100-character limit on YouTube while accepting 100 chars cleanly', () => {
  const videoRef = {
    fileName: 'sample.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 5_000_000,
    durationSeconds: 45,
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    storageProvider: 'local_device_reference' as const,
  };
  const platforms = buildPlatforms(true);

  const okRes = validatePublishingClient({
    sourceType: 'video',
    video: videoRef,
    platforms,
    youtubeContent: {...baseYouTube, title: 'A'.repeat(100)},
    facebookContent: {...baseFacebook, enabled: false},
    instagramContent: {...baseInstagram, enabled: false},
  });
  assert.equal(okRes.checks.youtube.valid, true);

  const tooLongRes = validatePublishingClient({
    sourceType: 'video',
    video: videoRef,
    platforms,
    youtubeContent: {...baseYouTube, title: 'A'.repeat(101)},
    facebookContent: {...baseFacebook, enabled: false},
    instagramContent: {...baseInstagram, enabled: false},
  });
  assert.equal(tooLongRes.checks.youtube.valid, false);
  assert.match(tooLongRes.checks.youtube.errors[0] ?? '', /100 characters/);
});

test('VideoUploadScreen renders redesigned layout: Common Details, collapsed platforms, Schedule Publish, and Publish All / Save Draft only', () => {
  const html = renderToStaticMarkup(
    <VideoUploadScreen
      userId="user-1"
      platforms={buildPlatforms(true)}
      onOpenConnectFlow={() => {}}
      onJobSaved={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );

  // Common Details & Copy All
  assert.match(html, /Common Details/);
  assert.match(html, /Copy All/);
  assert.match(html, /Title \*/);
  assert.match(html, /Description/);
  assert.match(html, /Tags/);

  // Platform Details rows & initially collapsed state
  assert.match(html, /Platform Details/);
  assert.match(html, /YouTube \(Video\)/);
  assert.match(html, /Facebook \(Video\)/);
  assert.match(html, /Instagram \(Video\)/);
  assert.match(html, /aria-label="Preview YouTube \(Video\)"/);
  assert.match(html, /aria-label="Preview Facebook \(Video\)"/);
  assert.match(html, /aria-label="Preview Instagram \(Video\)"/);
  const expandedMatches = html.match(/aria-expanded="false"/g) ?? [];
  assert.equal(expandedMatches.length, 3, 'All 3 platform sections must start collapsed');

  // Schedule Publish controls + platform checkboxes
  assert.match(html, /Schedule Publish/);
  assert.match(html, /type="date"/);
  assert.match(html, /type="time"/);
  assert.match(html, /aria-label="Toggle Schedule Publish"/);

  // Bottom actions: Publish All + Save Draft only
  assert.match(html, /Publish All/);
  assert.match(html, /Save Draft/);
  assert.doesNotMatch(html, /Publish Selected/);
  assert.doesNotMatch(html, /Copy to All/);
  assert.doesNotMatch(html, /Publish \/ Schedule All/);
});

test('ShortsUploadScreen renders Shorts/Reels labels, initially collapsed platforms, Schedule Publish, and Publish All / Save Draft only', () => {
  const html = renderToStaticMarkup(
    <ShortsUploadScreen
      userId="user-1"
      platforms={buildPlatforms(true)}
      onOpenConnectFlow={() => {}}
      onJobSaved={() => {}}
      onNavigate={() => {}}
      onNotify={() => {}}
    />
  );

  assert.match(html, /Common Details/);
  assert.match(html, /Copy All/);
  assert.match(html, /YouTube \(Shorts\)/);
  assert.match(html, /Facebook \(Reel\)/);
  assert.match(html, /Instagram \(Reel\)/);

  const expandedMatches = html.match(/aria-expanded="false"/g) ?? [];
  assert.equal(expandedMatches.length, 3, 'All 3 Shorts/Reels platform sections must start collapsed');

  assert.match(html, /Schedule Publish/);
  assert.match(html, /Publish All/);
  assert.match(html, /Save Draft/);
  assert.doesNotMatch(html, /Publish Selected/);
  assert.doesNotMatch(html, /Publish \/ Schedule All/);
});
