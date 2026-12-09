import crypto from 'node:crypto';
import {getEnv} from '../config/env.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const PAYLOAD_VERSION = 'v1';

export class TokenEncryptionConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenEncryptionConfigError';
  }
}

export class TokenEncryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenEncryptionError';
  }
}

function decodeEncryptionKey(rawKey?: string): Buffer {
  const candidate = (rawKey ?? getEnv().TOKEN_ENCRYPTION_KEY ?? '').trim();

  if (!candidate) {
    throw new TokenEncryptionConfigError(
      'TOKEN_ENCRYPTION_KEY is not configured. Token encryption/decryption cannot proceed without a 32-byte key.'
    );
  }

  if (/^[0-9a-fA-F]{64}$/.test(candidate)) {
    return Buffer.from(candidate, 'hex');
  }

  const base64Buf = Buffer.from(candidate, 'base64');
  if (base64Buf.length === 32 && base64Buf.toString('base64') === candidate) {
    return base64Buf;
  }

  throw new TokenEncryptionConfigError(
    'TOKEN_ENCRYPTION_KEY is invalid. Expected a 64-character hex string or a 32-byte base64 string.'
  );
}

export function isTokenEncryptionConfigured(rawKey?: string): boolean {
  try {
    decodeEncryptionKey(rawKey);
    return true;
  } catch {
    return false;
  }
}

export interface TokenCipherOptions {
  key?: string;
  aad?: string;
}

export function encryptToken(plaintext: string, options: TokenCipherOptions = {}): string {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TokenEncryptionError('Cannot encrypt an empty token.');
  }

  const key = decodeEncryptionKey(options.key);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  if (options.aad) {
    cipher.setAAD(Buffer.from(options.aad, 'utf8'));
  }

  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    PAYLOAD_VERSION,
    iv.toString('base64'),
    authTag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':');
}

export function decryptToken(encryptedPayload: string, options: TokenCipherOptions = {}): string {
  if (typeof encryptedPayload !== 'string' || encryptedPayload.length === 0) {
    throw new TokenEncryptionError('Encrypted token payload is empty.');
  }

  const parts = encryptedPayload.split(':');
  if (parts.length !== 4) {
    throw new TokenEncryptionError('Invalid encrypted token payload format.');
  }

  const [version, ivB64, tagB64, ciphertextB64] = parts;
  if (version !== PAYLOAD_VERSION || !ivB64 || !tagB64 || !ciphertextB64) {
    throw new TokenEncryptionError('Unsupported or malformed encrypted token version.');
  }

  const key = decodeEncryptionKey(options.key);
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new TokenEncryptionError('Invalid encrypted token nonce or authentication tag.');
  }

  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });

    if (options.aad) {
      decipher.setAAD(Buffer.from(options.aad, 'utf8'));
    }

    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    throw new TokenEncryptionError('Failed to decrypt or authenticate encrypted token.');
  }
}
