type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERNS = [
  'password',
  'secret',
  'token',
  'authorization',
  'cookie',
  'database_url',
  'connectionstring',
  'encryption_key',
  'apikey',
  'api_key',
  'private_key',
  'client_email',
  'service_account',
  'id_token',
  'idtoken',
];

function maskConnectionUrls(input: string): string {
  return input.replace(
    /\b(postgres(?:ql)?):\/\/([^:\s/]+):([^@\s]+)@/gi,
    '$1://[REDACTED]:[REDACTED]@'
  );
}

export function sanitizeForLog(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[Truncated]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    return maskConnectionUrls(value);
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: maskConnectionUrls(value.message),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLog(item, depth + 1));
  }

  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (SENSITIVE_KEY_PATTERNS.some((pattern) => lower.includes(pattern))) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = sanitizeForLog(val, depth + 1);
      }
    }
    return output;
  }

  return value;
}

function getConfiguredLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL;
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return 'info';
}

function writeLog(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
  if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[getConfiguredLevel()]) {
    return;
  }

  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    service: 'jeenex-live-backend',
    message: maskConnectionUrls(message),
  };

  if (meta && Object.keys(meta).length > 0) {
    entry.meta = sanitizeForLog(meta);
  }

  const serialized = JSON.stringify(entry);
  if (level === 'error') {
    console.error(serialized);
  } else if (level === 'warn') {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export const logger = {
  debug: (message: string, meta?: Record<string, unknown>) => writeLog('debug', message, meta),
  info: (message: string, meta?: Record<string, unknown>) => writeLog('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => writeLog('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => writeLog('error', message, meta),
};
