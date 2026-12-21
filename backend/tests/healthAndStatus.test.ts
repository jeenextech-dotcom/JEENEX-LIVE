import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {after, before, describe, it} from 'node:test';
import {Router} from 'express';
import {z} from 'zod';
import {createApp} from '../src/app.js';
import {resetEnvCacheForTests} from '../src/config/env.js';
import {closePool} from '../src/db/pool.js';
import {validateRequest} from '../src/middleware/validateRequest.js';
import {sendSuccess} from '../src/utils/response.js';

describe('API v1 endpoints, CORS, Helmet headers, and error handling', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.FRONTEND_URL = 'https://jeenex-live.onrender.com';
    delete process.env.DATABASE_URL;
    resetEnvCacheForTests();

    const testRouter = Router();
    testRouter.post(
      '/__test-validation',
      validateRequest({
        body: z.object({title: z.string().min(3)}),
      }),
      (req, res) => sendSuccess(req, res, {received: req.body})
    );

    const app = createApp(testRouter);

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
    await closePool();
    resetEnvCacheForTests();
  });

  it('GET /api/v1/health returns structured API health and database status', async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get('x-content-type-options') === 'nosniff');
    assert.ok(res.headers.get('x-request-id'));

    const body = (await res.json()) as {
      success: boolean;
      data: {
        status: string;
        api: string;
        database: {status: string; connected: boolean};
        timestamp: string;
        version: string;
      };
      meta: {requestId: string; timestamp: string};
    };

    assert.equal(body.success, true);
    assert.equal(body.data.api, 'ok');
    assert.equal(body.data.version, 'v1');
    assert.equal(body.data.database.status, 'not_configured');
    assert.equal(body.data.database.connected, false);
    assert.ok(!Number.isNaN(Date.parse(body.data.timestamp)));
  });

  it('GET /api/v1/status returns service info without exposing secrets', async () => {
    const res = await fetch(`${baseUrl}/api/v1/status`);
    assert.equal(res.status, 200);

    const rawText = await res.text();
    assert.ok(!rawText.includes('TOKEN_ENCRYPTION_KEY'));
    assert.ok(!rawText.includes('postgres://'));

    const body = JSON.parse(rawText) as {
      success: boolean;
      data: {
        service: string;
        brand: string;
        apiVersion: string;
        capabilities: {oauthEnabled: boolean};
      };
    };

    assert.equal(body.success, true);
    assert.equal(body.data.service, 'jeenex-live-backend');
    assert.equal(body.data.brand, 'JEENEX.TECH');
    assert.equal(body.data.apiVersion, 'v1');
    assert.equal(body.data.capabilities.oauthEnabled, false);
  });

  it('allows configured FRONTEND_URL origin and rejects disallowed origins', async () => {
    const allowedRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: {Origin: 'https://jeenex-live.onrender.com'},
    });
    assert.equal(allowedRes.status, 200);
    assert.equal(
      allowedRes.headers.get('access-control-allow-origin'),
      'https://jeenex-live.onrender.com'
    );

    const deniedRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: {Origin: 'https://evil.example.com'},
    });
    assert.equal(deniedRes.status, 403);
    assert.equal(deniedRes.headers.get('access-control-allow-origin'), null);

    const capacitorRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: {Origin: 'https://localhost'},
    });
    assert.equal(capacitorRes.status, 200);
    assert.equal(
      capacitorRes.headers.get('access-control-allow-origin'),
      'https://localhost'
    );

    const spoofedRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: {Origin: 'https://localhost.evil.com'},
    });
    assert.equal(spoofedRes.status, 403);
    assert.equal(spoofedRes.headers.get('access-control-allow-origin'), null);
  });

  it('returns consistent 404 JSON error for unknown endpoints', async () => {
    const res = await fetch(`${baseUrl}/api/v1/nonexistent`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as {
      success: boolean;
      error: {code: string; message: string};
    };
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'NOT_FOUND');
  });

  it('validates JSON payloads with Zod and handles malformed JSON cleanly', async () => {
    const invalidZod = await fetch(`${baseUrl}/api/v1/__test-validation`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({title: 'ab'}),
    });
    assert.equal(invalidZod.status, 400);
    const zodBody = (await invalidZod.json()) as {
      success: boolean;
      error: {code: string};
    };
    assert.equal(zodBody.success, false);
    assert.equal(zodBody.error.code, 'VALIDATION_ERROR');

    const malformedJson = await fetch(`${baseUrl}/api/v1/__test-validation`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: '{invalid-json',
    });
    assert.equal(malformedJson.status, 400);
    const malformedBody = (await malformedJson.json()) as {
      success: boolean;
      error: {code: string};
    };
    assert.equal(malformedBody.success, false);
    assert.equal(malformedBody.error.code, 'INVALID_JSON');
  });
});
