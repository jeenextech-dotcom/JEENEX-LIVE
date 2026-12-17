import type {
  FacebookContentPayload,
  InstagramContentPayload,
  YouTubeContentPayload,
} from '../types/publishing';

export const YOUTUBE_TITLE_MAX_CHARS = 100;

export function truncateYouTubeTitle(commonTitle: string): string {
  return commonTitle.slice(0, YOUTUBE_TITLE_MAX_CHARS);
}

export function parseTagString(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function mergePendingTags(tags: string[], pendingInput: string): string[] {
  const seen = new Set(tags.map((tag) => tag.toLowerCase()));
  const next = [...tags];
  for (const candidate of parseTagString(pendingInput)) {
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      next.push(candidate);
    }
  }
  return next;
}

export interface ApplyCommonDetailsParams {
  commonTitle: string;
  commonDescription: string;
  commonTags: string[];
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
}

export interface ApplyCommonDetailsResult {
  youtube: YouTubeContentPayload;
  facebook: FacebookContentPayload;
  instagram: InstagramContentPayload;
}

/**
 * Mandatory Common Title Copy All behavior:
 * - YouTube: first 100 CHARACTERS only (never words).
 * - Facebook: complete Common Title verbatim (no truncation).
 * - Instagram: complete Common Title verbatim (no truncation).
 * - Common Description & Tags copy unchanged to supported YouTube fields.
 */
export function applyCommonDetailsCopyAll(
  params: ApplyCommonDetailsParams
): ApplyCommonDetailsResult {
  return {
    youtube: {
      ...params.youtube,
      title: truncateYouTubeTitle(params.commonTitle),
      description: params.commonDescription,
      tags: [...params.commonTags],
    },
    facebook: {
      ...params.facebook,
      title: params.commonTitle,
    },
    instagram: {
      ...params.instagram,
      caption: params.commonTitle,
    },
  };
}
