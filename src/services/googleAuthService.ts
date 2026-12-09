import {GoogleIdentityProfile} from '../types/app';

/**
 * Modular Google Authentication Service for JEENEX LIVE.
 *
 * Security & Architecture Rules:
 * - Requests only minimum identity scopes (openid, email, profile).
 * - Never requests YouTube or Facebook permissions during Google Login.
 * - Never stores Google passwords, OAuth client secrets, or raw tokens in frontend code.
 * - Uses Google subject ID (sub / UID) as the stable primary identity key.
 * - Ready to be backed by Firebase Authentication or a secure Render OAuth backend.
 */

export const GOOGLE_IDENTITY_SCOPES = ['openid', 'email', 'profile'] as const;

export type GoogleAuthStartResult =
  | {
      status: 'unconfigured_prototype';
      message: string;
      requiredSetup: string[];
    }
  | {
      status: 'authenticated';
      identity: GoogleIdentityProfile;
      isNewUser: boolean;
    };

/**
 * Checks whether a real Google OAuth client / Firebase Auth configuration
 * is available at runtime. Returns false in the frontend-only prototype phase.
 */
export function isGoogleAuthConfigured(): boolean {
  const clientId = import.meta.env.VITE_GOOGLE_OAUTH_CLIENT_ID as string | undefined;
  const firebaseApiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  return Boolean(clientId?.trim() || firebaseApiKey?.trim());
}

/**
 * Derives a stable, scoped JEENEX LIVE user ID from Google's unique subject identifier (sub/UID),
 * never relying on mutable email addresses as the primary identity key.
 */
export function createScopedUserId(googleSub: string): string {
  const normalized = googleSub.replace(/[^a-zA-Z0-9_-]/g, '');
  return `jeenex_g_${normalized}`;
}

/**
 * Initiates Google Sign-In.
 * In the current prototype phase without configured OAuth credentials/backend,
 * this intentionally refuses to fabricate a fake successful Google authentication
 * and returns an explicit development/prototype status.
 */
export async function startGoogleSignIn(): Promise<GoogleAuthStartResult> {
  if (!isGoogleAuthConfigured()) {
    return {
      status: 'unconfigured_prototype',
      message:
        'Google OAuth credentials and backend token verification are not configured in this frontend prototype.',
      requiredSetup: [
        'Configure Firebase Authentication (Google provider) or a backend OAuth client on Render.',
        'Verify Google ID tokens server-side and map the Google subject ID (UID) to a JEENEX LIVE user record.',
        'Keep YouTube, Facebook, and Instagram channel authorizations separate from basic Google sign-in.',
      ],
    };
  }

  // Placeholder boundary for future Firebase Auth `signInWithPopup(auth, googleProvider)`
  // or backend PKCE OAuth redirect flow.
  return {
    status: 'unconfigured_prototype',
    message: 'Google OAuth provider adapter is awaiting backend token verification setup.',
    requiredSetup: [
      'Connect the token verification endpoint before enabling production sign-in.',
    ],
  };
}
