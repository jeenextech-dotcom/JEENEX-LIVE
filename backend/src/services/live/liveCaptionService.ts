import {GoogleGenAI} from '@google/genai';
import {getEnv} from '../../config/env.js';
import {AppError} from '../../utils/errors.js';

export type CaptionLanguage = 'hi' | 'en';

export interface LiveCaptionAudioInput {
  audioBase64: string;
  mimeType: string;
  language: CaptionLanguage;
}

export interface LiveCaptionTranscribeResult {
  text: string | null;
  ignored: boolean;
  reason: string | null;
}

export interface AudioInteractionsClient {
  interactions: {
    create(params: {
      model: string;
      input: Array<
        | {type: 'audio'; data: string; mime_type: string}
        | {type: 'text'; text: string}
      >;
      store?: boolean;
    }): Promise<{
      outputs?: Array<{type?: string; text?: string}>;
    }>;
  };
}

// Per Gemini Interactions API speech/audio requirements:
// gemini-3.5-transcribe MUST use v1beta and module-scoped client initialization.
let cachedAudioAiKey: string | null = null;
let cachedAudioAi: GoogleGenAI | null = null;

function getAudioAiClient(): AudioInteractionsClient {
  const apiKey = getEnv().GEMINI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      'GEMINI_API_KEY is not configured on the backend for Live Auto Captions.',
      {
        statusCode: 503,
        code: 'LIVE_CAPTIONS_NOT_CONFIGURED',
        expose: true,
      }
    );
  }
  if (!cachedAudioAi || cachedAudioAiKey !== apiKey) {
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
    });
    cachedAudioAiKey = apiKey;
  }
  return cachedAudioAi as unknown as AudioInteractionsClient;
}

const NO_SPEECH_TOKEN = '__NO_SPEECH__';

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/webm',
  'audio/ogg',
  'audio/mp3',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
]);

const KNOWN_HALLUCINATION_EXACT = new Set([
  'thanks for watching',
  'thank you for watching',
  'please subscribe',
  'like and subscribe',
  'subscribe to my channel',
  'subtitles by',
  'captioned by',
  'music',
  'applause',
  'silence',
  'noise',
  'inaudible',
  'unintelligible',
  'unknown',
  'you',
  'thank you',
  'bye',
  'देखने के लिए धन्यवाद',
  'कृपया सब्सक्राइब करें',
  'चैनल को सब्सक्राइब करें',
  'धन्यवाद',
  'हाँ',
  'जी',
]);

export function buildStrictCaptionPrompt(language: CaptionLanguage): string {
  if (language === 'hi') {
    return [
      'You are an ultra-strict real-time Hindi broadcast speech-to-caption transcriber.',
      'MANDATORY RULES:',
      '1. Listen ONLY for clear, intelligible human speech from the primary speaker.',
      '2. COMPLETELY IGNORE and return literally __NO_SPEECH__ if the audio contains: kitchen utensils clanking (plates, spoons, vessels, pressure cooker, frying), mixer/grinder/blender motor noise, fan/AC hum, background music, television, distant chatter, breathing, coughs, or unclear/faint mumbling.',
      '3. NEVER guess, complete incomplete words, or invent sentences. Only write what is clearly understood with high certainty. जो साफ समझ आए, सिर्फ वही लिखे। जो समझ न आए, उसे छोड़ दे। गलत अनुमान लगाकर कभी न लिखे।',
      '4. Output strictly in clean, grammatically correct standard Hindi (शुद्ध हिंदी) in Devanagari script with proper punctuation (like । or ?). English technical/recipe nouns commonly spoken in Hindi may stay clear.',
      '5. Do NOT output timestamps, explanations, brackets like [noise], quotes, or speaker labels. Return ONLY the clean caption sentence OR literally __NO_SPEECH__.',
    ].join('\n');
  }

  return [
    'You are an ultra-strict real-time English live broadcast speech-to-caption transcriber.',
    'MANDATORY RULES:',
    '1. Listen ONLY for clear, intelligible human speech from the primary speaker.',
    '2. COMPLETELY IGNORE and return literally __NO_SPEECH__ if the audio contains: kitchen utensils clanking (plates, spoons, pans, mixer/grinder), fan/AC hum, background music, TV audio, ambient chatter, silence, breathing, or unclear mumbling.',
    '3. NEVER guess, hallucinate, or fill in unclear words. Only write words that are clearly understood. If anything is ambiguous or noise-dominated, drop it or return __NO_SPEECH__.',
    '4. Output clean, grammatically punctuated English broadcast captions.',
    '5. Do NOT output timestamps, brackets like [music] or (inaudible), quotes, or explanations. Return ONLY the clean caption text OR literally __NO_SPEECH__.',
  ].join('\n');
}

export function filterCaptionTranscript(
  rawOutput: string | null | undefined,
  language: CaptionLanguage
): LiveCaptionTranscribeResult {
  const trimmed = (rawOutput ?? '')
    .replace(/\u200B/g, '')
    .replace(/^["'`“”]+|["'`“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!trimmed) {
    return {text: null, ignored: true, reason: 'empty_output'};
  }

  if (
    trimmed.toUpperCase().includes(NO_SPEECH_TOKEN) ||
    /^\[.*\]$/.test(trimmed) ||
    /^\(.*\)$/.test(trimmed) ||
    /^<.*>$/.test(trimmed)
  ) {
    return {text: null, ignored: true, reason: 'no_clear_speech'};
  }

  // Strip stray bracketed annotations if embedded
  const cleaned = trimmed
    .replace(/\[[^\]]{1,40}\]/g, '')
    .replace(/\([^)]{1,40}\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return {text: null, ignored: true, reason: 'bracketed_noise_tag'};
  }

  const normalizedCheck = cleaned
    .toLowerCase()
    .replace(/[.!?।,;:…\-–—]+$/g, '')
    .trim();

  if (normalizedCheck.length < 2 || KNOWN_HALLUCINATION_EXACT.has(normalizedCheck)) {
    return {text: null, ignored: true, reason: 'filtered_hallucination_or_filler'};
  }

  // Reject pure punctuation or single repeated character spam (e.g., "....", "आआआ", "hhhh")
  if (!/[\p{L}\p{N}]/u.test(cleaned)) {
    return {text: null, ignored: true, reason: 'no_alphanumeric_chars'};
  }
  const lettersOnly = cleaned.replace(/[^\p{L}]/gu, '');
  if (lettersOnly.length >= 4 && new Set(lettersOnly).size <= 1) {
    return {text: null, ignored: true, reason: 'repeated_single_glyph'};
  }

  if (language === 'hi') {
    // Reject output that is exclusively unintelligible gibberish symbols; allow Devanagari + standard Latin/numerals
    const hasDevanagariOrLatin = /[\u0900-\u097FA-Za-z0-9]/.test(cleaned);
    if (!hasDevanagariOrLatin) {
      return {text: null, ignored: true, reason: 'invalid_script'};
    }
  }

  return {
    text: cleaned.slice(0, 220),
    ignored: false,
    reason: null,
  };
}

export async function transcribeLiveCaptionAudio(
  input: LiveCaptionAudioInput,
  options: {
    aiClient?: AudioInteractionsClient;
  } = {}
): Promise<LiveCaptionTranscribeResult> {
  const cleanMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? 'audio/wav';
  if (!ALLOWED_AUDIO_MIME_TYPES.has(cleanMime)) {
    throw new AppError(`Unsupported caption audio format: ${cleanMime}`, {
      statusCode: 400,
      code: 'UNSUPPORTED_CAPTION_AUDIO_MIME',
      expose: true,
    });
  }

  const cleanBase64 = input.audioBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length < 64) {
    return {text: null, ignored: true, reason: 'audio_too_short'};
  }

  // Max ~750 KB decoded WAV/WebM payload for real-time short utterances
  const approxBytes = Math.floor((cleanBase64.length * 3) / 4);
  if (approxBytes > 750 * 1024) {
    throw new AppError('Audio caption chunk exceeds 750 KB limit.', {
      statusCode: 413,
      code: 'CAPTION_AUDIO_TOO_LARGE',
      expose: true,
    });
  }

  const client = options.aiClient ?? getAudioAiClient();
  const prompt = buildStrictCaptionPrompt(input.language);

  const interaction = await client.interactions.create({
    model: 'gemini-3.5-transcribe',
    input: [
      {type: 'audio', data: cleanBase64, mime_type: cleanMime},
      {type: 'text', text: prompt},
    ],
    store: false,
  });

  const outputs = interaction.outputs ?? [];
  const textParts = outputs
    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text as string);

  const combined = textParts.join(' ').trim();
  return filterCaptionTranscript(combined, input.language);
}
