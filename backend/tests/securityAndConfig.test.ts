import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {describe, it} from 'node:test';
import {parseEnv} from '../src/config/env.js';
import {resolveSslConfig} from '../src/db/pool.js';
import {
  decryptToken,
  encryptToken,
  TokenEncryptionConfigError,
  TokenEncryptionError,
} from '../src/security/tokenEncryption.js';
import {sanitizeForLog} from '../src/utils/logger.js';

describe('Security, AES-256-GCM token encryption, and environment configuration', () => {
  const validHexKey = crypto.randomBytes(32).toString('hex');
  const validBase64Key = crypto.randomBytes(32).toString('base64');

  it('encrypts and decrypts tokens roundtrip using AES-256-GCM (hex and base64 keys)', () => {
    const sampleToken = 'ya29.sample-access-token-value';
    const ciphertextHex = encryptToken(sampleToken, {
      key: validHexKey,
      aad: 'user-1:youtube',
    });

    assert.ok(ciphertextHex.startsWith('v1:'));
    assert.ok(!ciphertextHex.includes(sampleToken));

    const decryptedHex = decryptToken(ciphertextHex, {
      key: validHexKey,
      aad: 'user-1:youtube',
    });
    assert.equal(decryptedHex, sampleToken);

    const ciphertextB64 = encryptToken(sampleToken, {key: validBase64Key});
    const decryptedB64 = decryptToken(ciphertextB64, {key: validBase64Key});
    assert.equal(decryptedB64, sampleToken);
  });

  it('fails securely when TOKEN_ENCRYPTION_KEY is missing or tampered ciphertext is supplied', () => {
    assert.throws(
      () => encryptToken('secret-token', {key: ''}),
      TokenEncryptionConfigError
    );

    const encrypted = encryptToken('secret-token', {
      key: validHexKey,
      aad: 'user-1:youtube',
    });

    assert.throws(
      () => decryptToken(encrypted, {key: validHexKey, aad: 'user-2:youtube'}),
      TokenEncryptionError
    );

    const parts = encrypted.split(':');
    parts[3] = Buffer.from('tampered-ciphertext').toString('base64');
    assert.throws(
      () => decryptToken(parts.join(':'), {key: validHexKey, aad: 'user-1:youtube'}),
      TokenEncryptionError
    );
  });

  it('rejects wildcard CORS and missing FRONTEND_URL in production', () => {
    assert.throws(() =>
      parseEnv({
        NODE_ENV: 'production',
        PORT: '4000',
      })
    );

    assert.throws(() =>
      parseEnv({
        NODE_ENV: 'production',
        FRONTEND_URL: '*',
      })
    );

    const validProd = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://jeenex-live.onrender.com/',
      TOKEN_ENCRYPTION_KEY: validHexKey,
    });
    assert.deepEqual(validProd.FRONTEND_ORIGINS, ['https://jeenex-live.onrender.com']);
  });

  it('detects Render internal vs external PostgreSQL SSL requirements safely', () => {
    assert.equal(
      resolveSslConfig('postgres://user:pass@dpg-abc123-a/jeenex_live', 'auto', true),
      false
    );
    assert.deepEqual(
      resolveSslConfig(
        'postgres://user:pass@dpg-abc123-a.oregon-postgres.render.com/jeenex_live',
        'auto',
        true
      ),
      {rejectUnauthorized: false}
    );
    assert.deepEqual(
      resolveSslConfig('postgres://user:pass@localhost:5432/jeenex?sslmode=require', 'auto', true),
      {rejectUnauthorized: true}
    );
  });

  it('redacts sensitive tokens and DATABASE_URL credentials from structured logs', () => {
    const sanitized = sanitizeForLog({
      access_token: 'raw-secret',
      message: 'Failed connecting to postgres://admin:supersecret@db.example.com:5432/app',
    }) as Record<string, string>;

    assert.equal(sanitized.access_token, '[REDACTED]');
    assert.ok(!sanitized.message.includes('supersecret'));
    assert.ok(sanitized.message.includes('[REDACTED]'));
  });
});
