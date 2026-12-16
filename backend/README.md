# JEENEX LIVE Backend API (Phase 1)

Production-ready Node.js, Express, TypeScript, and PostgreSQL backend foundation for **JEENEX LIVE** (`JEENEX.TECH`).

---

## 1. Backend Architecture

The `/backend` service is completely decoupled from the React + Vite frontend and is designed to deploy independently as a **Render Web Service**:

- **Runtime & Framework**: Node.js (`>=22.12.0`), Express.js, TypeScript (`NodeNext` ESM)
- **Database**: PostgreSQL using `pg` (`node-postgres` connection pool) and version-controlled SQL migrations
- **Validation**: `zod` for strict startup environment validation and request validation middleware
- **Security**: `helmet` security headers, strict `cors` origin allowlist (`FRONTEND_URL`), AES-256-GCM token encryption utilities, and log redaction
- **Observability**: Structured JSON request/error logging with `X-Request-Id` correlation and standardized API JSON envelopes

### Directory Structure

```text
backend/
├── migrations/
│   └── 001_initial_schema.sql      # Idempotent PostgreSQL schema + constraints + indexes
├── src/
│   ├── config/env.ts               # Zod environment validation & CORS origin normalization
│   ├── db/
│   │   ├── pool.ts                 # Reusable PostgreSQL pool + Render SSL handling
│   │   ├── migrator.ts             # Checksum-verified, non-destructive SQL migration runner
│   │   └── migrate.ts              # CLI entrypoint (npm run migrate / --status / --validate)
│   ├── middleware/
│   │   ├── errorHandler.ts         # Centralized 404 and error handler
│   │   ├── requestContext.ts       # X-Request-Id generation & propagation
│   │   ├── requestLogger.ts        # Structured HTTP request logger
│   │   └── validateRequest.ts      # Reusable Zod params/query/body validator
│   ├── routes/v1/
│   │   ├── health.ts               # GET /api/v1/health
│   │   ├── status.ts               # GET /api/v1/status
│   │   └── index.ts                # v1 router
│   ├── security/
│   │   └── tokenEncryption.ts      # AES-256-GCM encryption/decryption utilities
│   ├── utils/
│   │   ├── errors.ts               # Typed AppError subclasses
│   │   ├── logger.ts               # Structured logger with secret/URL redaction
│   │   └── response.ts             # Standardized JSON envelopes
│   ├── app.ts                      # Express app factory
│   └── server.ts                   # HTTP server bootstrap & graceful shutdown
├── tests/                          # Automated node:test suite
├── .env.example
├── package.json
└── tsconfig.json
```

---

## 2. Local Setup

Prerequisites:
- Node.js `>= 22.12.0`
- npm `>= 10`
- PostgreSQL 15+ (local or Render PostgreSQL)

```bash
cd backend
npm install
cp .env.example .env
```

Generate a 32-byte (64-char hex) encryption key for `TOKEN_ENCRYPTION_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 3. Environment Variables

Defined in `backend/.env.example`:

| Variable | Required | Description |
|---|---|---|
| `NODE_ENV` | Yes (`production` on Render) | `development`, `test`, or `production` |
| `PORT` | Optional (default `4000`) | HTTP listen port (Render injects `PORT` automatically) |
| `FRONTEND_URL` | Required in `production` | Comma-separated allowed frontend origin(s), e.g. `https://jeenex-live.onrender.com` |
| `FIREBASE_PROJECT_ID` | Required for Firebase Auth/Firestore | Firebase Project ID (`jeenex-live`) |
| `FIREBASE_CLIENT_EMAIL` | Required for Firestore Admin | Service account `client_email` |
| `FIREBASE_PRIVATE_KEY` | Required for Firestore Admin | Service account PEM `private_key` |
| `DATABASE_URL` | Optional (Legacy/Backup PostgreSQL) | PostgreSQL connection URL (`postgres://` or `postgresql://`) |
| `DB_SSL` | Optional (default `auto`) | `auto`, `true`, or `false` |
| `DB_SSL_REJECT_UNAUTHORIZED` | Optional (default `true`) | Set `false` only if using self-signed/Render-managed external certs without custom CA |
| `TOKEN_ENCRYPTION_KEY` | Required for token encryption | 64-char hex string or 32-byte base64 key for AES-256-GCM |
| `LOG_LEVEL` | Optional (default `info`) | `debug`, `info`, `warn`, or `error` |

---

## 4. PostgreSQL Database Setup

Create a PostgreSQL database (for example, `jeenex_live`) and set `DATABASE_URL` in `.env` (locally) or in the Render Web Service Environment settings (production):

- **Render Internal Database URL** (recommended when backend and DB are in the same Render region): `DB_SSL=auto` automatically connects without forcing TLS on internal private networking.
- **Render External Database URL** (`.render.com` host): `DB_SSL=auto` automatically enables SSL.

Initial schema tables created by `001_initial_schema.sql`:
- `users`
- `platform_connections` (with unique constraint on `(user_id, platform, platform_account_id)`)
- `live_sessions`
- `live_session_destinations`
- `scheduled_lives`
- `audit_logs`
- `schema_migrations` (managed automatically by the migration runner)

---

## 5. Database Migration Commands

All migrations are versioned SQL files under `backend/migrations/`, tracked in `schema_migrations`, executed inside transactions, and validated against destructive SQL (`DROP TABLE`, `TRUNCATE`, `DELETE FROM`).

```bash
# Validate migration files without connecting to PostgreSQL
npm run migrate:validate

# Check which migrations are applied vs pending
npm run migrate:status

# Apply pending migrations safely (development)
npm run migrate

# Apply pending migrations in compiled production environment (Render)
npm run migrate:prod
```

---

## 6. Local Development Commands

```bash
cd backend
npm run dev       # Starts server with tsx watch on 0.0.0.0:PORT
npm run lint      # Runs tsc --noEmit
npm test          # Runs automated API, security, and migration tests
```

---

## 7. Production Build Commands

```bash
cd backend
npm ci
npm run build     # Compiles TypeScript into dist/ and copies migrations/ into dist/migrations/
npm start         # Runs node dist/server.js
```

---

## 8. Render Web Service Deployment Settings

Create a **Web Service** on Render connected to `jeenextech-dotcom/JEENEX-LIVE` (separate from the existing Render Static Site):

- **Root Directory**: `backend`
- **Environment / Runtime**: `Node`
- **Build Command**: `npm ci && npm run build`
- **Start Command**: `npm start`
- **Health Check Path**: `/api/v1/health`

After provisioning your Render PostgreSQL instance and linking `DATABASE_URL`, run migrations via Render Shell or a pre-deploy command:

```bash
npm run migrate:prod
```

---

## 9. API Endpoint Documentation

### `GET /api/v1/health`
Returns API status, live PostgreSQL connectivity check, server timestamp, and API version.
- Returns HTTP `200` when API is healthy (and DB is connected or not yet configured).
- Returns HTTP `503` when `DATABASE_URL` is configured but PostgreSQL is unreachable.

Example response:
```json
{
  "success": true,
  "data": {
    "status": "ok",
    "api": "ok",
    "database": {
      "status": "connected",
      "connected": true,
      "latencyMs": 3.42
    },
    "timestamp": "2026-12-09T07:10:00.000Z",
    "version": "v1"
  },
  "meta": {
    "requestId": "6f7b9b74-9c2d-4a56-9a35-0e0e04f1e6b1",
    "timestamp": "2026-12-09T07:10:00.000Z"
  }
}
```

### `GET /api/v1/status`
Returns basic non-sensitive service metadata (`service`, `brand`, `apiVersion`, `environment`, `uptimeSeconds`, `timestamp`, and boolean `capabilities`).

### `GET /api/v1/auth/me` *(Protected)*
Requires `Authorization: Bearer <firebase-id-token>`. Verifies the Firebase ID token via Firebase Admin SDK and returns the authenticated identity (`uid`, `email`, `emailVerified`, `displayName`, `photoURL`).

### `GET /api/v1/user/profile` *(Protected)*
Requires `Authorization: Bearer <firebase-id-token>`. Fetches (or initializes on first login) the user's profile document in Cloud Firestore (`users/{uid}`).

### `PUT /api/v1/user/profile` *(Protected)*
Requires `Authorization: Bearer <firebase-id-token>`. Updates `displayName` and optional `photoURL` in Cloud Firestore (`users/{uid}`) for the authenticated user only and records an event in `audit_logs`.

### `GET /api/v1/platforms/connections` & `GET /api/v1/platforms/plans/current` *(Protected)*
Returns sanitized YouTube, Facebook Page, and Instagram Professional account connection summaries (never exposing encrypted tokens), media storage capabilities (`MEDIA_STORAGE_PROVIDER`), and current subscription capability tier (`free_personal`, `creator`, `professional`).

### `POST /api/v1/publishing/validate`, `POST /api/v1/publishing/jobs`, `POST /api/v1/publishing/jobs/schedule`, `POST /api/v1/publishing/jobs/catch-up`, `GET /api/v1/publishing/jobs`, `GET /api/v1/publishing/jobs/:jobId`, `POST /api/v1/publishing/jobs/:jobId/retry` *(Protected)*
Enforces platform-specific Video/Shorts/Reels constraints and SSRF-safe HTTPS temporary media URL validation, runs YouTube/Facebook/Instagram publishing independently (`Promise.allSettled`), prevents duplicate publishing via `idempotencyKey`, and retries only failed/pending platforms. When official OAuth credentials (`YOUTUBE_CLIENT_ID/SECRET`, `META_APP_ID/SECRET`) or connected tokens are absent, endpoints return honest `integration_pending` status.

### `POST /api/v1/publishing/scheduler/tick` *(Render Free External Cron Trigger)*
Requires `SCHEDULER_CRON_SECRET` via `X-Scheduler-Secret: <secret>` or `Authorization: Bearer <secret>`. On **Render Free** plans, web services spin down after ~15 minutes of inactivity, pausing the in-process 30-second timer. Configure an external cron (every 1–5 minutes via `cron-job.org`, GitHub Actions, or Render Cron) to `POST` to `/api/v1/publishing/scheduler/tick`. In addition, cold starts, `/api/v1/health` pings, job list refreshes, and `POST /api/v1/publishing/jobs/catch-up` automatically run due catch-up ticks so missed jobs execute reliably on wake.

---

## 10. Security Precautions

- **No wildcard CORS**: `FRONTEND_URL` must list explicit `http://` or `https://` origin(s); `*` is rejected at startup.
- **No secrets in code or logs**: `DATABASE_URL` and `TOKEN_ENCRYPTION_KEY` are read solely from environment variables, and the logger automatically masks passwords, tokens, and Postgres credentials.
- **Authenticated token encryption**: `encryptToken` and `decryptToken` use AES-256-GCM with unique 96-bit random IVs, optional AAD binding, and fail securely if `TOKEN_ENCRYPTION_KEY` is missing or invalid.
- **Parameterized SQL**: All database queries use parameterized `$1, $2, ...` placeholders.
- **Migrations never wipe production data**: Startup never drops or seeds tables; migrations are explicit, checksummed, and non-destructive.
