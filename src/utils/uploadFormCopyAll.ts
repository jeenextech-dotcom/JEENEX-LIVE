import type {
  FacebookContentPayload,
  InstagramContentPayload,
  YouTubeContentPayload,
} from '../types/publishing';

export const YOUTUBE_TITLE_MAX_CHARS = 100;
export const YOUTUBE_DESCRIPTION_MAX_CHARS = 5000;
export const YOUTUBE_TAGS_MAX_COUNT = 30;
export const YOUTUBE_TAGS_TOTAL_MAX_CHARS = 500;

export const FACEBOOK_TITLE_MAX_CHARS = 255;
export const FACEBOOK_DESCRIPTION_UI_MAX_CHARS = 8000;
export const FACEBOOK_DESCRIPTION_API_MAX_CHARS = 63206;

export const INSTAGRAM_CAPTION_MAX_CHARS = 2200;

export interface ManualPlatformEdits {
  youtubeTitle: boolean;
  youtubeDescription: boolean;
  youtubeTags: boolean;
  facebookTitle: boolean;
  facebookCaption: boolean;
  instagramCaption: boolean;
}

export const DEFAULT_MANUAL_PLATFORM_EDITS: ManualPlatformEdits = {
  youtubeTitle: false,
  youtubeDescription: false,
  youtubeTags: false,
  facebookTitle: false,
  facebookCaption: false,
  instagramCaption: false,
};

export function truncateYouTubeTitle(commonTitle: string): string {
  return commonTitle.slice(0, YOUTUBE_TITLE_MAX_CHARS);
}

export function parseTagString(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim().replace(/^#+/, '').trim())
    .filter(Boolean);
}

export function cleanTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const rawTag of tags) {
    const normalized = rawTag.trim().replace(/^#+/, '').trim();
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      cleaned.push(normalized);
    }
  }
  return cleaned;
}

export function mergePendingTags(tags: string[], pendingInput: string): string[] {
  const base = cleanTags(tags);
  const seen = new Set(base.map((tag) => tag.toLowerCase()));
  const next = [...base];
  for (const candidate of parseTagString(pendingInput)) {
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      next.push(candidate);
    }
  }
  return next;
}

export function toSingleHashtagToken(rawTag: string): string | null {
  const compact = rawTag
    .trim()
    .replace(/^#+/, '')
    .replace(/[^\p{L}\p{N}_]+/gu, '');
  return compact ? `#${compact}` : null;
}

export function formatTagsAsHashtags(tags: string[]): string {
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const rawTag of tags) {
    const token = toSingleHashtagToken(rawTag);
    if (!token) continue;
    const key = token.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push(token);
    }
  }
  return tokens.join(' ');
}

export function mergeDescriptionWithHashtags(
  description: string,
  tags: string[]
): string {
  const trimmedDesc = description.trim();
  const existingHashtags = new Set(
    (trimmedDesc.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((item) => item.toLowerCase())
  );
  const missingTokens: string[] = [];
  const seenMissing = new Set<string>();

  for (const rawTag of tags) {
    const token = toSingleHashtagToken(rawTag);
    if (!token) continue;
    const lower = token.toLowerCase();
    if (existingHashtags.has(lower) || seenMissing.has(lower)) continue;
    seenMissing.add(lower);
    missingTokens.push(token);
  }

  if (missingTokens.length === 0) {
    return trimmedDesc;
  }
  const hashLine = missingTokens.join(' ');
  return trimmedDesc ? `${trimmedDesc}\n\n${hashLine}` : hashLine;
}

export function buildFacebookCombinedDescription(
  description: string,
  tags: string[]
): string {
  const trimmedDesc = description.trim();
  const keywordsLine = cleanTags(tags).join(', ');

  if (!keywordsLine) return trimmedDesc;
  return trimmedDesc ? `${trimmedDesc}\n\n${keywordsLine}` : keywordsLine;
}

export function buildInstagramCombinedCaption(
  title: string,
  description: string,
  tags: string[]
): string {
  const trimmedTitle = title.trim();
  const trimmedDesc = description.trim();
  const cleanedTags = cleanTags(tags);
  const existingHashtags = new Set(
    (trimmedDesc.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((item) => item.toLowerCase())
  );
  const missingHashtags = formatTagsAsHashtags(
    cleanedTags.filter((tag) => {
      const token = toSingleHashtagToken(tag);
      return token ? !existingHashtags.has(token.toLowerCase()) : false;
    })
  );
  const keywordsLine = cleanedTags.join(', ');

  const parts: string[] = [];
  if (trimmedTitle) {
    parts.push(trimmedTitle);
  }
  if (trimmedDesc) {
    if (
      trimmedTitle &&
      trimmedDesc.toLowerCase().startsWith(trimmedTitle.toLowerCase())
    ) {
      parts[0] = trimmedDesc;
    } else {
      parts.push(trimmedDesc);
    }
  }
  if (missingHashtags) {
    parts.push(missingHashtags);
  }
  if (keywordsLine) {
    parts.push(keywordsLine);
  }
  return parts.join('\n\n');
}

export interface ApplyCommonDetailsParams {
  commonTitle: string;
  commonDescription: string;
  commonTags: string[];
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
  respectManualEdits?: Partial<ManualPlatformEdits>;
}

export interface ApplyCommonDetailsResult {
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
}

/**
 * Smart Common Content Copy All:
 * - YouTube: Title separately (first 100 chars), Description + mapped #hashtags, Tags (clean array).
 * - Facebook: Title separately (full title, validated up to 255 chars), Description + Keywords combined in caption.
 * - Instagram: Combined Caption = Title + Description + Hashtags + Keywords (validated up to 2,200 chars).
 * - When `respectManualEdits` is supplied, untouched fields auto-sync while manual edits remain preserved.
 *   When omitted (explicit Copy All click), all platform fields intentionally sync from Common Content.
 */
export function applyCommonDetailsCopyAll(
  params: ApplyCommonDetailsParams
): ApplyCommonDetailsResult {
  const edits = params.respectManualEdits;
  const cleanedTags = cleanTags(params.commonTags);
  const mappedDescriptionWithTags = mergeDescriptionWithHashtags(
    params.commonDescription,
    cleanedTags
  );
  const mappedFacebookDescription = buildFacebookCombinedDescription(
    params.commonDescription,
    cleanedTags
  );
  const mappedInstagramCaption = buildInstagramCombinedCaption(
    params.commonTitle,
    params.commonDescription,
    cleanedTags
  );

  return {
    youtube: {
      ...params.youtube,
      title: edits?.youtubeTitle
        ? params.youtube.title
        : truncateYouTubeTitle(params.commonTitle),
      description: edits?.youtubeDescription
        ? params.youtube.description
        : mappedDescriptionWithTags,
      tags: edits?.youtubeTags
        ? params.youtube.tags
        : cleanedTags.slice(0, YOUTUBE_TAGS_MAX_COUNT),
      hashtags: [],
    },
    facebook: {
      ...params.facebook,
      title: edits?.facebookTitle ? params.facebook.title : params.commonTitle,
      caption: edits?.facebookCaption
        ? params.facebook.caption
        : mappedFacebookDescription,
      hashtags: [],
    },
    instagram: {
      ...params.instagram,
      caption: edits?.instagramCaption
        ? params.instagram.caption
        : mappedInstagramCaption,
      hashtags: [],
    },
  };
}
