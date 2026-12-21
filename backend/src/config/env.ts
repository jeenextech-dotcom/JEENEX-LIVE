import dotenv from 'dotenv';
import {z} from 'zod';

dotenv.config({quiet: true});

const PLACEHOLDER_OR_WILDCARD = new Set(['*', 'null']);
export const CAPACITOR_ANDROID_ORIGIN = 'https://localhost';

export function isAllowedAppOrigin(origin: string | undefined, env: AppEnv = getEnv()): boolean {
  if (!origin?.trim()) {
    return false;
  }
  try {
    const normalized = new URL(origin).origin;
    return (
      normalized === CAPACITOR_ANDROID_ORIGIN ||
      env.FRONTEND_ORIGINS.includes(normalized)
    );
  } catch {
    return false;
  }
}

function normalizeFrontendOrigins(rawValue: string | undefined, nodeEnv: string): string[] {
  const trimmed = rawValue?.trim() ?? '';

  if (!trimmed) {
    if (nodeEnv === 'production') {
      throw new Error(
        'FRONTEND_URL is required in production and must list one or more explicit http(s) origins (wildcard * is not allowed).'
      );
    }
    return ['http://localhost:3000', 'http://127.0.0.1:3000'];
  }

  const parts = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error('FRONTEND_URL must contain at least one valid origin URL.');
  }

  const normalized: string[] = [];
  for (const part of parts) {
    if (PLACEHOLDER_OR_WILDCARD.has(part) || part.includes('*')) {
      throw new Error('Wildcard origins (*) are not permitted in FRONTEND_URL.');
    }
    let parsed: URL;
    try {
      parsed = new URL(part);
    } catch {
      throw new Error(`Invalid FRONTEND_URL origin: "${part}"`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`FRONTEND_URL origin must use http or https: "${part}"`);
    }
    normalized.push(parsed.origin);
  }

  return Array.from(new Set(normalized));
}

export function isValidEncryptionKeyFormat(rawKey: string): boolean {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return true;
  }
  try {
    const decoded = Buffer.from(trimmed, 'base64');
    return decoded.length === 32 && decoded.toString('base64') === trimmed;
  } catch {
    return false;
  }
}

export function normalizeFirebasePrivateKey(rawValue: string | undefined): string | undefined {
  let cleaned = rawValue?.trim();
  if (!cleaned) return undefined;
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  cleaned = cleaned.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
  return cleaned || undefined;
}

function isValidPemPrivateKey(val: string | undefined): boolean {
  return (
    !val ||
    (val.includes('-----BEGIN PRIVATE KEY-----') &&
      val.includes('-----END PRIVATE KEY-----'))
  );
}

interface ParsedServiceAccountJson {
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
}

function parseServiceAccountJsonEnv(
  rawValue: string | undefined
): ParsedServiceAccountJson | undefined {
  const trimmed = rawValue?.trim();
  if (!trimmed) return undefined;

  let jsonText = trimmed;
  if (!jsonText.startsWith('{')) {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        jsonText = decoded;
      }
    } catch {
      // Keep original text so JSON.parse failure reports clearly below
    }
  }

  let parsedObj: unknown;
  try {
    parsedObj = JSON.parse(jsonText);
  } catch {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON must be valid Firebase service account JSON (or base64-encoded JSON).'
    );
  }

  if (!parsedObj || typeof parsedObj !== 'object') {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must be a JSON object.');
  }

  const record = parsedObj as Record<string, unknown>;
  const projectId =
    typeof record.project_id === 'string' && record.project_id.trim()
      ? record.project_id.trim()
      : undefined;
  const clientEmail =
    typeof record.client_email === 'string' && record.client_email.trim()
      ? record.client_email.trim()
      : undefined;
  const privateKey =
    typeof record.private_key === 'string'
      ? normalizeFirebasePrivateKey(record.private_key)
      : undefined;

  if (!clientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON is missing a valid client_email field.'
    );
  }
  if (!privateKey || !isValidPemPrivateKey(privateKey)) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON is missing a valid PEM private_key field.'
    );
  }

  return {projectId, clientEmail, privateKey};
}

function stripOuterQuotes(rawValue: string | undefined): string | undefined {
  let cleaned = rawValue?.trim();
  if (!cleaned) return undefined;
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned || undefined;
}

function normalizeR2EndpointEnv(rawValue: string | undefined): string | undefined {
  const cleaned = stripOuterQuotes(rawValue);
  if (!cleaned) return undefined;
  return cleaned.replace(/\/+$/, '') || undefined;
}

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  FRONTEND_URL: z.string().optional(),
  DATABASE_URL: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    })
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
        } catch {
          return false;
        }
      },
      {message: 'DATABASE_URL must be a valid postgres:// or postgresql:// connection URL.'}
    ),
  DB_SSL: z.enum(['auto', 'true', 'false']).default('auto'),
  DB_SSL_REJECT_UNAUTHORIZED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    })
    .refine((val) => !val || isValidEncryptionKeyFormat(val), {
      message: 'TOKEN_ENCRYPTION_KEY must be a 64-character hex string or a 32-byte base64 string.',
    }),
  FIREBASE_PROJECT_ID: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    }),
  FIREBASE_CLIENT_EMAIL: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    })
    .refine((val) => !val || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val), {
      message: 'FIREBASE_CLIENT_EMAIL must be a valid service account email address.',
    }),
  FIREBASE_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((val) => normalizeFirebasePrivateKey(val))
    .refine((val) => isValidPemPrivateKey(val), {
      message: 'FIREBASE_PRIVATE_KEY must be a valid PEM private key.',
    }),
  FIREBASE_SERVICE_ACCOUNT_JSON: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    }),
  YOUTUBE_CLIENT_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  YOUTUBE_CLIENT_SECRET: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  YOUTUBE_OAUTH_REDIRECT_URI: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'YOUTUBE_OAUTH_REDIRECT_URI must be a valid http:// or https:// URL.'}
    ),
  META_APP_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  META_APP_SECRET: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  META_LOGIN_CONFIG_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  INSTAGRAM_APP_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  INSTAGRAM_APP_SECRET: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  BACKEND_URL: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)?.replace(/\/+$/, '') || undefined)
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'BACKEND_URL must be a valid http:// or https:// URL.'}
    ),
  RENDER_EXTERNAL_URL: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)?.replace(/\/+$/, '') || undefined)
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'RENDER_EXTERNAL_URL must be a valid http:// or https:// URL.'}
    ),
  INSTAGRAM_OAUTH_REDIRECT_URI: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'INSTAGRAM_OAUTH_REDIRECT_URI must be a valid http:// or https:// URL.'}
    ),
  FACEBOOK_OAUTH_REDIRECT_URI: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'FACEBOOK_OAUTH_REDIRECT_URI must be a valid http:// or https:// URL.'}
    ),
  FACEBOOK_LOGIN_CONFIG_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  FACEBOOK_OAUTH_SCOPES: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      if (!trimmed) return undefined;
      const items = trimmed
        .split(/[\s,]+/)
        .map((item) => item.trim())
        .filter(Boolean);
      return items.length > 0 ? Array.from(new Set(items)) : undefined;
    })
    .refine(
      (items) => !items || items.every((item) => /^[a-z0-9_]+$/i.test(item)),
      {
        message:
          'FACEBOOK_OAUTH_SCOPES must contain valid comma-separated Meta permission names.',
      }
    ),
  MEDIA_STORAGE_PROVIDER: z
    .enum(['none', 'external_url'])
    .default('external_url'),
  MEDIA_STORAGE_DIR: z
    .string()
    .optional()
    .transform((val) => val?.trim() || undefined),
  MEDIA_STORAGE_QUOTA_BYTES: z
    .coerce
    .number()
    .int()
    .min(1024)
    .optional(),
  FIREBASE_STORAGE_BUCKET: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  S3_ENDPOINT: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)?.replace(/\/+$/, '') || undefined)
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      {message: 'S3_ENDPOINT must be a valid http:// or https:// URL.'}
    ),
  S3_REGION: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  S3_BUCKET: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  S3_ACCESS_KEY_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  S3_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .optional()
    .transform((val) => (val === undefined ? undefined : val === 'true')),
  R2_ACCOUNT_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val))
    .refine((val) => !val || /^[a-zA-Z0-9_-]{8,128}$/.test(val), {
      message: 'R2_ACCOUNT_ID must contain only valid account ID characters.',
    }),
  R2_ENDPOINT: z
    .string()
    .optional()
    .transform((val) => normalizeR2EndpointEnv(val))
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          if (parsed.protocol !== 'https:') return false;
          if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
          const host = parsed.hostname.toLowerCase();
          return host.endsWith('.r2.cloudflarestorage.com');
        } catch {
          return false;
        }
      },
      {
        message:
          'R2_ENDPOINT must be a valid https://<account>.r2.cloudflarestorage.com URL without credentials, query parameters, or fragments.',
      }
    ),
  R2_ACCESS_KEY_ID: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  R2_SECRET_ACCESS_KEY: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
  R2_BUCKET_NAME: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val))
    .refine((val) => !val || /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(val), {
      message: 'R2_BUCKET_NAME must be a valid Cloudflare R2 bucket name.',
    }),
  SCHEDULER_CRON_SECRET: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = val?.trim();
      return trimmed ? trimmed : undefined;
    })
    .refine((val) => !val || val.length >= 16, {
      message: 'SCHEDULER_CRON_SECRET must be at least 16 characters long.',
    }),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  FFMPEG_PATH: z
    .string()
    .optional()
    .transform((val) => val?.trim() || undefined),
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((val) => stripOuterQuotes(val)),
});

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  PORT: number;
  FRONTEND_ORIGINS: string[];
  DATABASE_URL?: string;
  DB_SSL: 'auto' | 'true' | 'false';
  DB_SSL_REJECT_UNAUTHORIZED: boolean;
  TOKEN_ENCRYPTION_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_CLIENT_EMAIL?: string;
  FIREBASE_PRIVATE_KEY?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  YOUTUBE_OAUTH_REDIRECT_URI?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_LOGIN_CONFIG_ID?: string;
  INSTAGRAM_APP_ID?: string;
  INSTAGRAM_APP_SECRET?: string;
  BACKEND_URL?: string;
  RENDER_EXTERNAL_URL?: string;
  INSTAGRAM_OAUTH_REDIRECT_URI?: string;
  FACEBOOK_OAUTH_REDIRECT_URI?: string;
  FACEBOOK_LOGIN_CONFIG_ID?: string;
  FACEBOOK_OAUTH_SCOPES?: string[];
  MEDIA_STORAGE_PROVIDER: 'none' | 'external_url';
  MEDIA_STORAGE_DIR?: string;
  MEDIA_STORAGE_QUOTA_BYTES?: number;
  FIREBASE_STORAGE_BUCKET?: string;
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_FORCE_PATH_STYLE?: boolean;
  R2_ACCOUNT_ID?: string;
  R2_ENDPOINT?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  SCHEDULER_CRON_SECRET?: string;
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';
  FFMPEG_PATH?: string;
  GEMINI_API_KEY?: string;
  API_VERSION: 'v1';
}

export function parseEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = rawEnvSchema.parse(source);
  const frontendOrigins = normalizeFrontendOrigins(parsed.FRONTEND_URL, parsed.NODE_ENV);
  const serviceAccountFromJson = parseServiceAccountJsonEnv(
    parsed.FIREBASE_SERVICE_ACCOUNT_JSON
  );

  const resolvedClientEmail =
    parsed.FIREBASE_CLIENT_EMAIL ?? serviceAccountFromJson?.clientEmail;
  const resolvedPrivateKey =
    parsed.FIREBASE_PRIVATE_KEY ?? serviceAccountFromJson?.privateKey;
  const resolvedProjectId =
    parsed.FIREBASE_PROJECT_ID ??
    serviceAccountFromJson?.projectId ??
    (resolvedClientEmail ? 'jeenex-live' : undefined);

  if (
    (resolvedClientEmail && !resolvedPrivateKey) ||
    (!resolvedClientEmail && resolvedPrivateKey)
  ) {
    throw new Error(
      'FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY must both be provided together.'
    );
  }

  return {
    NODE_ENV: parsed.NODE_ENV,
    PORT: parsed.PORT,
    FRONTEND_ORIGINS: frontendOrigins,
    DATABASE_URL: parsed.DATABASE_URL,
    DB_SSL: parsed.DB_SSL,
    DB_SSL_REJECT_UNAUTHORIZED: parsed.DB_SSL_REJECT_UNAUTHORIZED,
    TOKEN_ENCRYPTION_KEY: parsed.TOKEN_ENCRYPTION_KEY,
    FIREBASE_PROJECT_ID: resolvedProjectId,
    FIREBASE_CLIENT_EMAIL: resolvedClientEmail,
    FIREBASE_PRIVATE_KEY: resolvedPrivateKey,
    YOUTUBE_CLIENT_ID: parsed.YOUTUBE_CLIENT_ID,
    YOUTUBE_CLIENT_SECRET: parsed.YOUTUBE_CLIENT_SECRET,
    YOUTUBE_OAUTH_REDIRECT_URI: parsed.YOUTUBE_OAUTH_REDIRECT_URI,
    META_APP_ID: parsed.META_APP_ID,
    META_APP_SECRET: parsed.META_APP_SECRET,
    META_LOGIN_CONFIG_ID: parsed.META_LOGIN_CONFIG_ID,
    INSTAGRAM_APP_ID: parsed.INSTAGRAM_APP_ID,
    INSTAGRAM_APP_SECRET: parsed.INSTAGRAM_APP_SECRET,
    BACKEND_URL: parsed.BACKEND_URL,
    RENDER_EXTERNAL_URL: parsed.RENDER_EXTERNAL_URL,
    INSTAGRAM_OAUTH_REDIRECT_URI: parsed.INSTAGRAM_OAUTH_REDIRECT_URI,
    FACEBOOK_OAUTH_REDIRECT_URI: parsed.FACEBOOK_OAUTH_REDIRECT_URI,
    FACEBOOK_LOGIN_CONFIG_ID: parsed.FACEBOOK_LOGIN_CONFIG_ID,
    FACEBOOK_OAUTH_SCOPES: parsed.FACEBOOK_OAUTH_SCOPES,
    MEDIA_STORAGE_PROVIDER: parsed.MEDIA_STORAGE_PROVIDER,
    MEDIA_STORAGE_DIR: parsed.MEDIA_STORAGE_DIR,
    MEDIA_STORAGE_QUOTA_BYTES: parsed.MEDIA_STORAGE_QUOTA_BYTES,
    FIREBASE_STORAGE_BUCKET: parsed.FIREBASE_STORAGE_BUCKET,
    S3_ENDPOINT: parsed.S3_ENDPOINT,
    S3_REGION: parsed.S3_REGION,
    S3_BUCKET: parsed.S3_BUCKET,
    S3_ACCESS_KEY_ID: parsed.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: parsed.S3_SECRET_ACCESS_KEY,
    S3_FORCE_PATH_STYLE: parsed.S3_FORCE_PATH_STYLE,
    R2_ACCOUNT_ID: parsed.R2_ACCOUNT_ID,
    R2_ENDPOINT: parsed.R2_ENDPOINT,
    R2_ACCESS_KEY_ID: parsed.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: parsed.R2_SECRET_ACCESS_KEY,
    R2_BUCKET_NAME: parsed.R2_BUCKET_NAME,
    SCHEDULER_CRON_SECRET: parsed.SCHEDULER_CRON_SECRET,
    LOG_LEVEL: parsed.LOG_LEVEL,
    FFMPEG_PATH: parsed.FFMPEG_PATH,
    GEMINI_API_KEY: parsed.GEMINI_API_KEY,
    API_VERSION: 'v1',
  };
}

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
