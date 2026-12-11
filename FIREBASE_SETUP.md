# JEENEX LIVE — Firebase Integration Phase 1 Setup Guide

**Project Name**: `JEENEX-LIVE`  
**Firebase Project ID**: `jeenex-live`  
**Plan**: Spark (Free)  
**Firestore Database**: `(default)` (Standard Edition)  
**Authentication**: Google Sign-In

---

## 1. Architecture Overview

- **Frontend (Render Static Site)**:
  - Initializes Firebase Web SDK (`src/services/firebaseClient.ts`) using `VITE_FIREBASE_*` environment variables.
  - Connects the **"Continue with Google"** button (`src/screens/AuthScreen.tsx` & `src/services/googleAuthService.ts`) to `GoogleAuthProvider` + `signInWithPopup`.
  - Persists auth state via `onAuthStateChanged` (`browserLocalPersistence`) and creates/updates `users/{uid}` in Cloud Firestore (`src/services/firestoreUserService.ts`) without creating duplicate user documents.
- **Backend (Render Web Service in `/backend`)**:
  - Initializes Firebase Admin SDK (`backend/src/config/firebaseAdmin.ts`) using `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`.
  - Verifies Firebase ID tokens in `backend/src/middleware/firebaseAuth.ts` and exposes protected endpoints:
    - `GET /api/v1/auth/me`
    - `GET /api/v1/user/profile`
    - `PUT /api/v1/user/profile`
  - Keeps existing PostgreSQL connection/migrations intact as legacy/backup infrastructure.
- **Firestore Security (`firestore.rules` & `firestore.indexes.json`)**:
  - Default-deny catch-all (`allow read, write: if false;`).
  - Users can read/update only their own `users/{uid}` profile.
  - `publishing_jobs` & `content_library`: users can read/list only their own records and save/update `draft` items; non-draft publishing states, platform post IDs, and published URLs are written exclusively by the backend Admin SDK.
  - `platform_connections` is completely locked from frontend reads/writes (`allow read, write: if false;`) so encrypted platform tokens are managed exclusively through the backend Admin SDK.
  - `audit_logs` is append-only from the backend Admin SDK and readable only by the owning user.
- **Video & Thumbnail Storage Policy (Spark Free Plan Safe)**:
  - Video files are **never** stored inside Firestore (`1 MiB` document limit) and **never** stored permanently on Render ephemeral disk.
  - YouTube/Facebook use direct platform uploads when OAuth credentials are configured; Instagram Graph API Reels require a temporary public HTTPS `video_url` validated against SSRF policies (`MEDIA_STORAGE_PROVIDER=external_url` or `s3_compatible`).

---

## 2. Environment Variables Required

### A. Frontend (Render Static Site — `jeenex-live.onrender.com`)

Get these values from **Firebase Console → Project Settings → General → Your apps (Web app)**:

| Variable | Value / Source |
|---|---|
| `VITE_FIREBASE_API_KEY` | Firebase Web App `apiKey` |
| `VITE_FIREBASE_AUTH_DOMAIN` | `jeenex-live.firebaseapp.com` |
| `VITE_FIREBASE_PROJECT_ID` | `jeenex-live` |
| `VITE_FIREBASE_STORAGE_BUCKET` | `jeenex-live.firebasestorage.app` (or `.appspot.com` from Console) |
| `VITE_FIREBASE_MESSAGING_SENDER_ID` | Firebase Web App `messagingSenderId` |
| `VITE_FIREBASE_APP_ID` | Firebase Web App `appId` |
| `VITE_BACKEND_API_URL` | *(Optional)* Your Render Web Service URL, e.g. `https://jeenex-live-backend.onrender.com` |

> After adding `VITE_*` variables in Render Static Site **Environment**, trigger **Manual Deploy → Clear build cache & deploy** because Vite bakes `VITE_*` variables into the bundle at build time.

### B. Backend (Render Web Service — Root Directory: `backend`)

Generate a Service Account private key in **Firebase Console → Project Settings → Service accounts → Generate new private key**, then set:

| Variable | Value / Source |
|---|---|
| `NODE_ENV` | `production` |
| `FRONTEND_URL` | `https://jeenex-live.onrender.com` |
| `BACKEND_URL` | Public HTTPS URL of your Render Web Service, e.g. `https://jeenex-live-backend.onrender.com` |
| `FIREBASE_PROJECT_ID` | `jeenex-live` |
| `FIREBASE_CLIENT_EMAIL` | `client_email` from the downloaded service account JSON |
| `FIREBASE_PRIVATE_KEY` | `private_key` from the downloaded service account JSON (keep `\n` newlines intact) |
| `TOKEN_ENCRYPTION_KEY` | 64-char hex or 32-byte base64 key for AES-256-GCM token encryption |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | *(Phase 2 Official OAuth)* Google Cloud Console YouTube Data API v3 credentials |
| `META_APP_ID` / `META_APP_SECRET` | Meta Developer App ID & App Secret for Instagram API with Unified Login & Facebook |
| `META_LOGIN_CONFIG_ID` | Configuration ID created in Meta Developer Dashboard under **Instagram API with Unified Login / Facebook Login for Business** |
| `INSTAGRAM_OAUTH_REDIRECT_URI` | *(Optional override)* Exact callback URL: `https://<your-render-backend-domain>/api/v1/platforms/instagram/oauth/callback` |
| `MEDIA_STORAGE_PROVIDER` | `external_url` (default), `s3_compatible`, or `none` |

> **Meta Developer Dashboard → Facebook Login for Business / Unified Login Valid OAuth Redirect URIs**: Register `https://<your-render-backend-domain>/api/v1/platforms/instagram/oauth/callback` (exact match, no secrets).

*(Never commit the downloaded service account JSON file or `.env` files to GitHub.)*

---

## 3. Manual Setup Checklist in Firebase Console

1. **Authorize Your Domains**:
   - Go to **Firebase Console → Authentication → Settings → Authorized domains**.
   - Add `jeenex-live.onrender.com` (and `localhost` for local testing).
2. **Deploy `firestore.rules` and `firestore.indexes.json`**:
   - Using Firebase CLI locally:
     ```bash
     firebase login
     firebase use jeenex-live
     firebase deploy --only firestore:rules,firestore:indexes
     ```
   - Or paste the contents of `firestore.rules` directly into **Firebase Console → Firestore Database → Rules → Publish**.
3. **Verify Spark Plan**:
   - Keep the project on **Spark (Free)** — no Blaze-only Firebase services (Cloud Functions, Extensions, etc.) are used.
