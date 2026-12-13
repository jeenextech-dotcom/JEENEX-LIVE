import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {createApp} from '../src/app.js';
import {parseEnv, resetEnvCacheForTests} from '../src/config/env.js';
import {
  getFirebaseAdminStatus,
  resetFirebaseAdminForTests,
} from '../src/config/firebaseAdmin.js';
import {createFirebaseAuthMiddleware} from '../src/middleware/firebaseAuth.js';
import {sanitizeForLog} from '../src/utils/logger.js';
import {sendSuccess} from '../src/utils/response.js';

describe('Firebase Admin config, ID token middleware, and protected endpoints', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    delete process.env.DATABASE_URL;
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    resetEnvCacheForTests();
    await resetFirebaseAdminForTests();

    const mockAuthRouter = Router();
    const mockRequireAuth = createFirebaseAuthMiddleware(async (token) => {
      if (token === 'valid-token') {
        return {
          uid: 'firebase-uid-123',
          email: 'creator@jeenex.tech',
          emailVerified: true,
          name: 'JEENEX Creator',
          picture: 'https://example.com/avatar.png',
        };
      }
      if (token === 'expired-token') {
        throw Object.assign(new Error('Token expired'), {
          code: 'auth/id-token-expired',
        });
      }
      throw Object.assign(new Error('Invalid token'), {
        code: 'auth/argument-error',
      });
    });

    mockAuthRouter.get('/__test-auth/me', mockRequireAuth, (req, res) => {
      sendSuccess(req, res, {user: req.authUser});
    });

    const app = createApp(mockAuthRouter);
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    closeServer = () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
  });

  after(async () => {
    await closeServer();
    await resetFirebaseAdminForTests();
    resetEnvCacheForTests();
  });

  it('validates Firebase Admin environment variables and normalizes escaped newlines', () => {
    const {privateKey} = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
      publicKeyEncoding: {type: 'spki', format: 'pem'},
    });

    const escapedKey = privateKey.replace(/\n/g, '\\n');

    const env = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://jeenex-live.onrender.com',
      FIREBASE_PROJECT_ID: 'jeenex-live',
      FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: escapedKey,
    });

    assert.equal(env.FIREBASE_PROJECT_ID, 'jeenex-live');
    assert.ok(env.FIREBASE_PRIVATE_KEY?.includes('\n'));

    assert.throws(() =>
      parseEnv({
        NODE_ENV: 'test',
        FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com',
      })
    );

    assert.throws(() =>
      parseEnv({
        NODE_ENV: 'test',
        FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com',
        FIREBASE_PRIVATE_KEY: 'not-a-valid-pem-key',
      })
    );
  });

  it('rejects missing, malformed, expired, and invalid Bearer tokens on protected routes', async () => {
    const missing = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert.equal(missing.status, 401);
    const missingBody = (await missing.json()) as {error: {code: string}};
    assert.equal(missingBody.error.code, 'AUTH_TOKEN_MISSING');

    const malformed = await fetch(`${baseUrl}/api/v1/user/profile`, {
      headers: {Authorization: 'Basic abc123'},
    });
    assert.equal(malformed.status, 401);
    const malformedBody = (await malformed.json()) as {error: {code: string}};
    assert.equal(malformedBody.error.code, 'INVALID_AUTH_HEADER');

    const expired = await fetch(`${baseUrl}/api/v1/__test-auth/me`, {
      headers: {Authorization: 'Bearer expired-token'},
    });
    assert.equal(expired.status, 401);
    const expiredBody = (await expired.json()) as {error: {code: string}};
    assert.equal(expiredBody.error.code, 'TOKEN_EXPIRED');

    const invalid = await fetch(`${baseUrl}/api/v1/__test-auth/me`, {
      headers: {Authorization: 'Bearer bad-token'},
    });
    assert.equal(invalid.status, 401);
    const invalidBody = (await invalid.json()) as {error: {code: string}};
    assert.equal(invalidBody.error.code, 'INVALID_TOKEN');
  });

  it('accepts valid verified token and rejects unauthenticated PUT /api/v1/user/profile', async () => {
    const valid = await fetch(`${baseUrl}/api/v1/__test-auth/me`, {
      headers: {Authorization: 'Bearer valid-token'},
    });
    assert.equal(valid.status, 200);
    const validBody = (await valid.json()) as {
      success: boolean;
      data: {user: {uid: string; email: string}};
    };
    assert.equal(validBody.success, true);
    assert.equal(validBody.data.user.uid, 'firebase-uid-123');
    assert.equal(validBody.data.user.email, 'creator@jeenex.tech');

    const unauthPut = await fetch(`${baseUrl}/api/v1/user/profile`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({displayName: 'Updated Name'}),
    });
    assert.equal(unauthPut.status, 401);
  });

  it('reports non-sensitive Firebase readiness and redacts private keys in logs', () => {
    const status = getFirebaseAdminStatus();
    assert.equal(status.configured, false);
    assert.equal(status.firestoreReady, false);

    const sanitized = sanitizeForLog({
      FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----secret',
      FIREBASE_CLIENT_EMAIL: 'svc@jeenex-live.iam.gserviceaccount.com',
    }) as Record<string, string>;

    assert.equal(sanitized.FIREBASE_PRIVATE_KEY, '[REDACTED]');
    assert.equal(sanitized.FIREBASE_CLIENT_EMAIL, '[REDACTED]');
  });

  it('supports FIREBASE_SERVICE_ACCOUNT_JSON (raw JSON or base64) and strips accidental wrapping quotes on FIREBASE_PRIVATE_KEY', () => {
    const {privateKey} = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
      publicKeyEncoding: {type: 'spki', format: 'pem'},
    });

    const rawServiceAccountJson = JSON.stringify({
      project_id: 'jeenex-live',
      client_email: 'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com',
      private_key: privateKey,
    });

    const parsedFromRawJson = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://jeenex-live.onrender.com',
      FIREBASE_SERVICE_ACCOUNT_JSON: rawServiceAccountJson,
    });
    assert.equal(parsedFromRawJson.FIREBASE_PROJECT_ID, 'jeenex-live');
    assert.equal(
      parsedFromRawJson.FIREBASE_CLIENT_EMAIL,
      'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com'
    );
    assert.ok(parsedFromRawJson.FIREBASE_PRIVATE_KEY?.includes('BEGIN PRIVATE KEY'));

    const parsedFromBase64Json = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://jeenex-live.onrender.com',
      FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(rawServiceAccountJson, 'utf8').toString(
        'base64'
      ),
    });
    assert.equal(parsedFromBase64Json.FIREBASE_PROJECT_ID, 'jeenex-live');
    assert.ok(parsedFromBase64Json.FIREBASE_PRIVATE_KEY?.includes('\n'));

    const quotedEscapedKey = `"${privateKey.replace(/\n/g, '\\n')}"`;
    const parsedFromQuotedKey = parseEnv({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://jeenex-live.onrender.com',
      FIREBASE_PROJECT_ID: 'jeenex-live',
      FIREBASE_CLIENT_EMAIL: 'firebase-adminsdk@jeenex-live.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: quotedEscapedKey,
    });
    assert.ok(
      parsedFromQuotedKey.FIREBASE_PRIVATE_KEY?.startsWith('-----BEGIN PRIVATE KEY-----')
    );
  });
});
