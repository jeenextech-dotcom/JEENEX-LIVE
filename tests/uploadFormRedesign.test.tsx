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
  FACEBOOK_TITLE_MAX_CHARS,
  INSTAGRAM_CAPTION_MAX_CHARS,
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
      name: 'Facebook Page',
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

test('Smart Copy All distributes YouTube (100 char title + desc/#tags), Facebook (title + desc/#tags), and Instagram (combined Caption)', () => {
  const titleOver100Chars =
    'Paneer ki Desi Dhaba Style Masala Recipe With Homemade Spices and Butter Gravy Step by Step Tutorial For Beginners in Hindi Special 2026 Edition';
  assert.equal(titleOver100Chars.length, 144);

  const commonDescription = 'Homemade paneer curry step-by-step recipe';
  const commonTags = ['Paneer Recipe', 'Healthy Recipe', 'Desi Food'];

  const copied = applyCommonDetailsCopyAll({
    commonTitle: titleOver100Chars,
    commonDescription,
    commonTags,
    youtube: baseYouTube,
    facebook: baseFacebook,
    instagram: baseInstagram,
  });

  // YouTube receives first 100 chars title, description + mapped hashtags, clean tags, empty hashtags array
  assert.equal(copied.youtube.title.length, YOUTUBE_TITLE_MAX_CHARS);
  assert.equal(copied.youtube.title, titleOver100Chars.slice(0, 100));
  assert.equal(truncateYouTubeTitle(titleOver100Chars).length, 100);
  assert.match(copied.youtube.description, /Homemade paneer curry step-by-step recipe/);
  assert.match(copied.youtube.description, /#PaneerRecipe #HealthyRecipe #DesiFood/);
  assert.deepEqual(copied.youtube.tags, commonTags);
  assert.deepEqual(copied.youtube.hashtags, []);

  // Facebook receives title separately and description + hashtags in caption
  assert.equal(copied.facebook.title, titleOver100Chars);
  assert.match(copied.facebook.caption, /Homemade paneer curry step-by-step recipe/);
  assert.match(copied.facebook.caption, /#PaneerRecipe #HealthyRecipe #DesiFood/);
  assert.deepEqual(copied.facebook.hashtags, []);

  // Instagram receives Title + Description + Hashtags cleanly merged in Caption
  assert.ok(copied.instagram.caption.startsWith(titleOver100Chars));
  assert.match(copied.instagram.caption, /Homemade paneer curry step-by-step recipe/);
  assert.match(copied.instagram.caption, /#PaneerRecipe #HealthyRecipe #DesiFood/);
  assert.deepEqual(copied.instagram.hashtags, []);
});

test('Smart Copy All preserves manual platform edits when respectManualEdits flags are set', () => {
  const updated = applyCommonDetailsCopyAll({
    commonTitle: 'New Common Title',
    commonDescription: 'New Common Description',
    commonTags: ['ButterPaneer'],
    youtube: {...baseYouTube, title: 'Custom Manual YT Title'},
    facebook: {...baseFacebook, title: 'Old FB', caption: 'Custom Manual FB Description'},
    instagram: {...baseInstagram, caption: 'Custom Manual IG Caption'},
    respectManualEdits: {
      youtubeTitle: true,
      facebookCaption: true,
      instagramCaption: true,
    },
  });

  assert.equal(updated.youtube.title, 'Custom Manual YT Title');
  assert.match(updated.youtube.description, /New Common Description/);
  assert.equal(updated.facebook.title, 'New Common Title');
  assert.equal(updated.facebook.caption, 'Custom Manual FB Description');
  assert.equal(updated.instagram.caption, 'Custom Manual IG Caption');
});

test('Common Tags mergePendingTags appends comma-separated pending input and deduplicates case-insensitively', () => {
  const merged = mergePendingTags(['Paneer Recipe', 'Quick'], 'quick, Desi Food, Spicy Curry');
  assert.deepEqual(merged, ['Paneer Recipe', 'Quick', 'Desi Food', 'Spicy Curry']);
});

test('validatePublishingClient enforces real character limits on YouTube (100/30 tags), Facebook (255 title), and Instagram (2200 caption)', () => {
  const videoRef = {
    fileName: 'sample.mp4',
    mimeType: 'video/mp4',
    fileSizeBytes: 5_000_000,
    durationSeconds: 45,
    width: 1080,
    height: 1920,
    aspectRatio: '9:16',
    storageProvider: 'local_device_reference' as const,
  };
  const platforms = buildPlatforms(true);

  const okRes = validatePublishingClient({
    sourceType: 'video',
    video: videoRef,
    platforms,
    youtubeContent: {...baseYouTube, title: 'A'.repeat(100), description: 'Valid desc'},
    facebookContent: {
      ...baseFacebook,
      title: 'B'.repeat(FACEBOOK_TITLE_MAX_CHARS),
      caption: 'Valid FB desc',
    },
    instagramContent: {
      ...baseInstagram,
      caption: 'C'.repeat(INSTAGRAM_CAPTION_MAX_CHARS),
    },
  });
  assert.equal(okRes.checks.youtube.valid, true);
  assert.equal(okRes.checks.facebook.valid, true);
  assert.equal(okRes.checks.instagram.valid, true);

  const tooLongRes = validatePublishingClient({
    sourceType: 'video',
    video: videoRef,
    platforms,
    youtubeContent: {
      ...baseYouTube,
      title: 'A'.repeat(101),
      tags: Array.from({length: 31}, (_, idx) => `tag${idx}`),
    },
    facebookContent: {
      ...baseFacebook,
      title: 'B'.repeat(FACEBOOK_TITLE_MAX_CHARS + 1),
      caption: 'Valid FB desc',
    },
    instagramContent: {
      ...baseInstagram,
      caption: 'C'.repeat(INSTAGRAM_CAPTION_MAX_CHARS + 1),
    },
  });
  assert.equal(tooLongRes.checks.youtube.valid, false);
  assert.equal(tooLongRes.checks.facebook.valid, false);
  assert.equal(tooLongRes.checks.instagram.valid, false);
  assert.match(tooLongRes.checks.youtube.errors.join(' '), /100/);
  assert.match(tooLongRes.checks.youtube.errors.join(' '), /30/);
  assert.match(tooLongRes.checks.facebook.errors.join(' '), /255/);
  assert.match(tooLongRes.checks.instagram.errors.join(' '), /2,200/);
});

test('VideoUploadScreen renders approved mockup workflow with Common Content, Add to Platforms, Edit popup trigger, Copy All, no duplicate inline Preview/Edit cards, and Publish All / Save Draft', () => {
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

  // Ordered workflow steps
  assert.match(html, /Upload Video/);
  assert.match(html, /MP4, MOV, WebM/);
  assert.match(html, /Tap to Select Video/);
  assert.match(html, /Thumbnail \/ Cover/);
  assert.match(html, /Common Content/);
  assert.match(html, /\(All Platforms\)/);
  assert.match(html, /Title \*/);
  assert.match(html, /Description \*/);
  assert.match(html, /Tags/);
  assert.match(html, /Add tag\.\.\./i);
  assert.match(html, /Add to Platforms/);
  assert.match(html, /aria-label="Add to YouTube"/);
  assert.match(html, /aria-label="Add to Facebook"/);
  assert.match(html, /aria-label="Add to Instagram"/);
  assert.match(html, />Edit</);
  assert.match(html, />Copy All</);

  // No duplicate inline Preview/Edit cards on main screen
  assert.doesNotMatch(html, /Platform Preview &amp; Edit/);
  // Old separate Hashtag input line must not exist
  assert.doesNotMatch(html, /Enter hashtags \(e\.g\./);

  // Live counters rendered on Content Details
  assert.match(html, /0 \/ 100/);
  assert.match(html, /0 \/ 5000/);

  // Schedule & Publish controls
  assert.match(html, /Schedule Publish/);
  assert.match(html, /type="date"/);
  assert.match(html, /type="time"/);
  assert.match(html, /Publish All/);
  assert.match(html, /Save Draft/);
});

test('ShortsUploadScreen renders approved Shorts/Reels workflow with Video/Shorts toggle, Content Details, single Edit trigger, Copy All, Schedule Publish, Publish to Platforms, and Publish All / Save Draft', () => {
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

  assert.match(html, /Shorts &amp; Reels/);
  assert.match(html, /Upload Short \/ Reel/);
  assert.match(html, /Tap to Select Short \/ Reel \(9:16\)/);
  assert.match(html, /Thumbnail \/ Cover/);
  assert.match(html, /Common Content/);
  assert.match(html, /Add to Platforms/);
  assert.match(html, />Edit</);
  assert.match(html, />Copy All</);
  assert.doesNotMatch(html, /Platform Preview &amp; Edit/);
  assert.match(html, /Schedule Publish/);
  assert.match(html, /Publish All/);
  assert.match(html, /Save Draft/);
});

test('Edit All Platforms modal portals above AppShell bottom nav with scrollable body and sticky Cancel/Save All footer on both upload screens', async () => {
  const {readFileSync} = await import('node:fs');
  const formSrc = readFileSync('src/components/UploadStudioForm.tsx', 'utf8');
  const shortsSrc = readFileSync('src/screens/ShortsUploadScreen.tsx', 'utf8');
  const videoSrc = readFileSync('src/screens/VideoUploadScreen.tsx', 'utf8');

  assert.match(shortsSrc, /<UploadStudioForm\b/);
  assert.match(videoSrc, /<UploadStudioForm\b/);

  // Portals out of <main class="relative z-10"> above AppShell bottom nav (z-30)
  assert.match(formSrc, /import \{createPortal\} from 'react-dom';/);
  assert.match(formSrc, /createPortal\(/);
  assert.match(formSrc, /document\.body\.style\.overflow = 'hidden'/);
  assert.match(
    formSrc,
    /aria-label="Edit All Platforms"\s+className="[^"]*fixed inset-0 z-\[60\][^"]*pb-\[calc\(68px_\+_env\(safe-area-inset-bottom\)\)\][^"]*lg:pb-4[^"]*"/
  );
  // Card clamps to overlay height, body scrolls independently, footer stays pinned
  assert.match(
    formSrc,
    /flex max-h-full min-h-0 w-full max-w-lg flex-col overflow-hidden/
  );
  assert.match(formSrc, /flex-1 min-h-0 overflow-y-auto overscroll-contain/);
  assert.match(
    formSrc,
    /shrink-0 z-10 flex items-center gap-2\.5 border-t border-slate-200 bg-white px-5 py-3/
  );
  assert.match(formSrc, />\s*Cancel\s*</);
  assert.match(formSrc, /<span>Save All<\/span>/);
});
