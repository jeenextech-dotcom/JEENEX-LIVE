import {useCallback, useEffect, useRef, useState} from 'react';
import {AppShell, type ShellActivityItem} from './components/AppShell';
import {ConnectAllPlatformsModal} from './components/ConnectAllPlatformsModal';
import {OfflineIndicator} from './components/OfflineIndicator';
import {PlatformConnectModal} from './components/PlatformConnectModal';
import {
  DEFAULT_PLATFORMS,
  DEFAULT_STUDIO_CONFIG,
  INITIAL_PROTOTYPE_STATE,
} from './data/seedData';
import {
  ActiveBroadcastScreen,
  type WebSocketIngestState,
} from './screens/ActiveBroadcastScreen';
import {AnalyticsScreen} from './screens/AnalyticsScreen';
import {AuthScreen} from './screens/AuthScreen';
import {HomeDashboardScreen} from './screens/HomeDashboardScreen';
import {LiveCompletedScreen} from './screens/LiveCompletedScreen';
import {LiveHistoryScreen} from './screens/LiveHistoryScreen';
import {LiveScheduleScreen} from './screens/LiveScheduleScreen';
import {LiveStudioScreen} from './screens/LiveStudioScreen';
import {PlatformConnectionsScreen} from './screens/PlatformConnectionsScreen';
import {PublishingHistoryScreen} from './screens/PublishingHistoryScreen';
import {RecordingsScreen} from './screens/RecordingsScreen';
import {SettingsScreen} from './screens/SettingsScreen';
import {ShortsUploadScreen} from './screens/ShortsUploadScreen';
import {SplashScreen} from './screens/SplashScreen';
import {VideoUploadScreen} from './screens/VideoUploadScreen';
import {
  clearConnectAllSession,
  persistConnectAllSession,
  readConnectAllSession,
} from './services/connectAllFlow';
import {
  getFirebaseAuth,
  initializeFirebaseServices,
  isFirebaseConfigured,
  testFirestoreConnection,
} from './services/firebaseClient';
import {saveDeviceMediaFile} from './services/deviceMediaStorage';
import {
  syncUserProfileOnLogin,
  updateFirestoreUserProfile,
} from './services/firestoreUserService';
import {
  completePendingGoogleRedirect,
  createScopedUserId,
  resolveFirebaseAuthProvider,
  signOutFirebase,
  subscribeToFirebaseAuthState,
} from './services/googleAuthService';
import {
  acquireDualFormatCameraMicStream,
  createDualFormatRecorderController,
  type DualFormatRecorderController,
} from './services/dualFormatRecorder';
import {
  acquireCameraMicStream,
  applyStreamTrackStates,
  createLiveCompositeController,
  createLiveMediaRecorder,
  evaluateLiveWsBackpressure,
  isAndroidWebViewRuntime,
  resolveAdaptiveLiveProcessingProfile,
  stopMediaStreamTracks,
  type LiveCompositeController,
} from './services/liveMediaCapture';
import {
  sanitizeDownloadFileName,
  saveFinalizedRecording,
} from './services/recordingsLibraryStorage';
import {mergePublishingJobLists} from './utils/publishingJobState';
import {LiveSpeechCaptioner} from './services/liveSpeechCaptioner';
import {
  buildLiveWebSocketUrl,
  fetchLiveComments,
  fetchLiveEligibility,
  fetchRealLiveHistoryFromBackend,
  mapLiveSessionHistoryToUiItem,
  pollLiveSessionOnBackend,
  postLiveComment,
  startLiveSessionOnBackend,
  stopLiveSessionOnBackend,
  transcribeLiveCaptionAudioViaBackend,
  uploadLiveSessionThumbnailViaBackend,
  type LiveEligibilitySnapshot,
  type LiveSessionPublicSummary,
} from './services/liveStreamingApiService';
import {
  parseOAuthReturnSearch,
  reconcilePlatformAccountAfterSync,
  type OAuthReturnHint,
} from './services/platformConnectionSync';
import {
  buildCleanCustomerDefaults,
  clearActivePrototypeSessionStorage,
  loadPrototypeState,
  PrototypePersistedState,
  savePrototypeState,
} from './services/prototypeStorage';
import {
  type BackendStatusCapabilities,
  buildContentLibraryFromJob,
  catchUpDueInstagramJobsViaBackend,
  disconnectFacebookFromBackend,
  disconnectInstagramFromBackend,
  disconnectYouTubeFromBackend,
  type FacebookOAuthScopeMode,
  type FacebookPublicPageItem,
  fetchBackendStatusCapabilities,
  fetchFacebookPagesFromBackend,
  fetchPlatformConnectionsWithStatusFromBackend,
  fetchUserPublishingJobsFromCloud,
  getBackendApiBaseUrl,
  restageAndPublishDueInstagramJobsFromIndexedDb,
  selectFacebookPageFromBackend,
  startFacebookOAuthFromBackend,
  startInstagramOAuthFromBackend,
  startYouTubeOAuthFromBackend,
  verifyFacebookPermissionsFromBackend,
} from './services/publishingApiService';
import {
  AppScreen,
  AppSettingsState,
  type AuthProvider,
  GoogleIdentityProfile,
  HistorySessionItem,
  type LiveCaptionLanguage,
  type LiveCaptionStylePreset,
  type LiveCaptionTextSize,
  type LiveChatComment,
  type LiveChatPlatformAvailability,
  type LocalRecordingItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  StudioConfig,
  UserProfile,
} from './types/app';
import type {PublishingJobRecord} from './types/publishing';

const SAMPLE_HISTORY_IDS = new Set(['hist-01', 'hist-02', 'hist-03']);

function isCustomerFirebaseSession(authProvider?: AuthProvider): boolean {
  return authProvider === 'google' || authProvider === 'email';
}

function sanitizePlatformsForCustomer(
  platforms: Record<PlatformId, PlatformAccount>
): Record<PlatformId, PlatformAccount> {
  const clean = (id: PlatformId): PlatformAccount => {
    const existing = platforms[id] ?? DEFAULT_PLATFORMS[id];
    if (existing.accountId) return existing;
    return {
      ...existing,
      accountId: null,
      profilePictureUrl: null,
      status: 'disconnected',
      connectionState: 'disconnected',
      isExpired: false,
      accountHandle: 'Not Connected',
      note: 'Connect via official OAuth in Connected Platforms.',
    };
  };
  return {
    youtube: clean('youtube'),
    facebook: clean('facebook'),
    instagram: clean('instagram'),
  };
}

function filterRealHistoryItems(items: HistorySessionItem[]): HistorySessionItem[] {
  return items.filter(
    (item) => item.isSample === false && !SAMPLE_HISTORY_IDS.has(item.id)
  );
}

function mergeLiveHistory(
  localItems: HistorySessionItem[],
  cloudItems: HistorySessionItem[]
): HistorySessionItem[] {
  const map = new Map<string, HistorySessionItem>();
  for (const item of filterRealHistoryItems(localItems)) {
    map.set(item.id, item);
  }
  for (const item of cloudItems) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

const SCREEN_TITLES: Record<AppScreen, string> = {
  splash: 'JEENEX LIVE',
  auth: 'Sign In',
  dashboard: 'Home Dashboard',
  studio: 'Live Studio',
  broadcast: 'Live Broadcast',
  live_completed: 'Live Completed',
  upload_video: 'Upload Video',
  upload_shorts: 'Upload Shorts / Reels',
  content: 'My Content & History',
  recordings: 'Recordings',
  schedule: 'Live Schedule',
  history: 'Live Broadcast Logs',
  analytics: 'Analytics & Activity',
  connections: 'Platform Connections',
  settings: 'Account Settings',
};

function formatDurationClock(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function mergeJobs(
  localJobs: PublishingJobRecord[],
  cloudJobs: PublishingJobRecord[]
): PublishingJobRecord[] {
  return mergePublishingJobLists(localJobs, cloudJobs);
}

export default function App() {
  const [persisted, setPersisted] = useState<PrototypePersistedState>(() =>
    loadPrototypeState(INITIAL_PROTOTYPE_STATE)
  );
  const [screenStack, setScreenStack] = useState<AppScreen[]>(['splash']);
  const [studioConfig, setStudioConfig] = useState<StudioConfig>(() => ({
    ...DEFAULT_STUDIO_CONFIG,
    quality: persisted.settings.videoQuality,
    resolution: persisted.settings.resolution,
  }));
  const [connectModalPlatform, setConnectModalPlatform] =
    useState<PlatformAccount | null>(null);
  const [connectAllModalOpen, setConnectAllModalOpen] = useState(false);
  const [connectAllSkipped, setConnectAllSkipped] = useState<PlatformId[]>(
    () => readConnectAllSession()?.skipped ?? []
  );
  const [facebookPages, setFacebookPages] = useState<FacebookPublicPageItem[]>([]);
  const [isLoadingFacebookPages, setIsLoadingFacebookPages] = useState(false);
  const [backendCapabilities, setBackendCapabilities] =
    useState<BackendStatusCapabilities | null>(null);
  const [isLoadingBackendCapabilities, setIsLoadingBackendCapabilities] =
    useState(false);
  const [isRefreshingConnections, setIsRefreshingConnections] = useState(false);
  const [isVerifyingFacebookPermissions, setIsVerifyingFacebookPermissions] =
    useState(false);
  const [draftToResume, setDraftToResume] = useState<PublishingJobRecord | null>(
    null
  );
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Real Live Streaming Runtime State
  const [liveMediaStream, setLiveMediaStream] = useState<MediaStream | null>(null);
  const liveMediaStreamRef = useRef<MediaStream | null>(null);
  const liveCompositeRef = useRef<LiveCompositeController | null>(null);
  const liveCaptionerRef = useRef<LiveSpeechCaptioner | null>(null);
  const liveRecorderRef = useRef<MediaRecorder | null>(null);
  const liveWsRef = useRef<WebSocket | null>(null);
  const [liveCameraError, setLiveCameraError] = useState<string | null>(null);
  const [isAcquiringCamera, setIsAcquiringCamera] = useState(false);
  const [isFlippingCamera, setIsFlippingCamera] = useState(false);
  const [liveEligibility, setLiveEligibility] = useState<LiveEligibilitySnapshot | null>(
    null
  );
  const [isCheckingEligibility, setIsCheckingEligibility] = useState(false);
  const [activeLiveSession, setActiveLiveSession] =
    useState<LiveSessionPublicSummary | null>(null);
  const [liveWsState, setLiveWsState] = useState<WebSocketIngestState>('closed');
  const [liveWsChunksSent, setLiveWsChunksSent] = useState(0);
  const liveWsChunksSentRef = useRef(0);
  const lastWsChunksUiSyncMsRef = useRef(0);
  const wsBackpressureThrottledRef = useRef(false);
  const lastWsBackpressureToastMsRef = useRef(0);
  const [liveWsErrorMessage, setLiveWsErrorMessage] = useState<string | null>(null);
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  const [overlayText, setOverlayText] = useState('');
  const [captionEnabled, setCaptionEnabled] = useState(false);
  const [captionLanguage, setCaptionLanguage] = useState<LiveCaptionLanguage>('hi');
  const [captionTextSize, setCaptionTextSize] = useState<LiveCaptionTextSize>('md');
  const [captionStyle, setCaptionStyle] = useState<LiveCaptionStylePreset>('orange');
  const [liveCaptionText, setLiveCaptionText] = useState('');
  const [captionStatus, setCaptionStatus] = useState<
    'idle' | 'listening' | 'transcribing' | 'error'
  >('idle');
  const [captionError, setCaptionError] = useState<string | null>(null);
  const [liveComments, setLiveComments] = useState<LiveChatComment[]>([]);
  const [liveChatAvailability, setLiveChatAvailability] = useState<Record<
    PlatformId,
    LiveChatPlatformAvailability
  > | null>(null);
  const [isRefreshingComments, setIsRefreshingComments] = useState(false);
  const ytChatPageTokenRef = useRef<string | null>(null);
  const activeLiveThumbnailMediaIdRef = useRef<{
    sessionId: string;
    mediaId: string;
  } | null>(null);
  const dualRecorderRef = useRef<DualFormatRecorderController | null>(null);
  const [dualRecordingActive, setDualRecordingActive] = useState(false);
  const [dualRecordingLabel, setDualRecordingLabel] = useState<string | null>(null);
  const [dualRecordingError, setDualRecordingError] = useState<string | null>(null);
  const [latestDualSavedRecording, setLatestDualSavedRecording] =
    useState<LocalRecordingItem | null>(null);

  const currentScreen = screenStack[screenStack.length - 1] ?? 'splash';

  const initialOAuthReturn =
    typeof window !== 'undefined'
      ? parseOAuthReturnSearch(window.location.search, window.location.hash)
      : null;
  const recentOAuthReturnRef = useRef<OAuthReturnHint | null>(initialOAuthReturn);
  const lastOAuthErrorByPlatformRef = useRef<Partial<Record<PlatformId, string>>>({});
  const [pendingOAuthReturn, setPendingOAuthReturn] =
    useState<OAuthReturnHint | null>(initialOAuthReturn);

  useEffect(() => {
    if (
      isFirebaseConfigured() &&
      !persisted.isAuthenticated &&
      persisted.user.uid === 'prototype-preview-user'
    ) {
      return;
    }
    savePrototypeState(persisted);
  }, [persisted]);

  useEffect(() => {
    if (!pendingOAuthReturn) return;
    recentOAuthReturnRef.current = pendingOAuthReturn;
    if (
      typeof window !== 'undefined' &&
      (window.location.search || window.location.hash)
    ) {
      window.history.replaceState({}, '', window.location.pathname);
    }
    const formatOAuthReturnError = (fallback: string): string => {
      const msg = pendingOAuthReturn.message || fallback;
      return pendingOAuthReturn.errorCode
        ? `[${pendingOAuthReturn.errorCode}] ${msg}`
        : msg;
    };

    if (pendingOAuthReturn.platform === 'youtube') {
      if (pendingOAuthReturn.status === 'connected') {
        delete lastOAuthErrorByPlatformRef.current.youtube;
        const handleLabel = pendingOAuthReturn.handle || '@youtube';
        setPersisted((prev) => ({
          ...prev,
          platforms: {
            ...prev.platforms,
            youtube: {
              ...prev.platforms.youtube,
              status: 'connected',
              connectionState: 'connected',
              isExpired: false,
              accountHandle: handleLabel,
              note: `YouTube channel connected (${handleLabel}).`,
            },
          },
        }));
        setToastMessage(`YouTube channel connected (${handleLabel})`);
      } else {
        const errorMsg = formatOAuthReturnError(
          'YouTube authorization did not complete.'
        );
        lastOAuthErrorByPlatformRef.current.youtube = errorMsg;
        setPersisted((prev) => ({
          ...prev,
          platforms: {
            ...prev.platforms,
            youtube: {
              ...prev.platforms.youtube,
              accountId: null,
              profilePictureUrl: null,
              status: 'disconnected',
              connectionState: 'disconnected',
              isExpired: false,
              accountHandle: 'Not Connected',
              note: errorMsg,
            },
          },
        }));
        setToastMessage(errorMsg);
      }
    } else if (pendingOAuthReturn.platform === 'facebook') {
      if (pendingOAuthReturn.status === 'connected') {
        delete lastOAuthErrorByPlatformRef.current.facebook;
        const pageLabel = pendingOAuthReturn.handle || 'Facebook Page';
        const count = pendingOAuthReturn.pageCount ?? 1;
        setPersisted((prev) => ({
          ...prev,
          platforms: {
            ...prev.platforms,
            facebook: {
              ...prev.platforms.facebook,
              status: 'connected',
              connectionState: 'connected',
              isExpired: false,
              accountHandle: pageLabel,
              note: `Facebook Page connected (${pageLabel}).`,
            },
          },
        }));
        setToastMessage(
          count > 1
            ? `Facebook Page connected (${pageLabel}) · ${count} Pages available to switch`
            : `Facebook Page connected (${pageLabel})`
        );
      } else {
        const errorMsg = formatOAuthReturnError(
          'Facebook Page authorization did not complete.'
        );
        lastOAuthErrorByPlatformRef.current.facebook = errorMsg;
        setPersisted((prev) => ({
          ...prev,
          platforms: {
            ...prev.platforms,
            facebook: {
              ...prev.platforms.facebook,
              accountId: null,
              profilePictureUrl: null,
              status: 'disconnected',
              connectionState: 'disconnected',
              isExpired: false,
              accountHandle: 'Not Connected',
              note: errorMsg,
            },
          },
        }));
        setToastMessage(errorMsg);
      }
    } else if (pendingOAuthReturn.status === 'connected') {
      delete lastOAuthErrorByPlatformRef.current.instagram;
      const handleLabel = pendingOAuthReturn.handle || '@instagram';
      setPersisted((prev) => ({
        ...prev,
        platforms: {
          ...prev.platforms,
          instagram: {
            ...prev.platforms.instagram,
            status: 'connected',
            connectionState: 'connected',
            isExpired: false,
            accountHandle: handleLabel,
            note: `Connected via Instagram Unified Login (${handleLabel}).`,
          },
        },
      }));
      setToastMessage(`Instagram connected (${handleLabel})`);
    } else {
      const errorMsg = formatOAuthReturnError(
        'Instagram authorization did not complete.'
      );
      lastOAuthErrorByPlatformRef.current.instagram = errorMsg;
      setPersisted((prev) => ({
        ...prev,
        platforms: {
          ...prev.platforms,
          instagram: {
            ...prev.platforms.instagram,
            accountId: null,
            profilePictureUrl: null,
            status: 'disconnected',
            connectionState: 'disconnected',
            isExpired: false,
            accountHandle: 'Not Connected',
            note: errorMsg,
          },
        },
      }));
      setToastMessage(errorMsg);
    }
    setPendingOAuthReturn(null);
  }, [pendingOAuthReturn]);

  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    const services = initializeFirebaseServices();
    if (!services) return;

    let currentAuthUid: string | null = null;
    let disposed = false;

    void completePendingGoogleRedirect().catch(() => null);

    const unsubscribe = subscribeToFirebaseAuthState((firebaseUser) => {
      if (!firebaseUser) {
        currentAuthUid = null;
        setPersisted((prev) =>
          isCustomerFirebaseSession(prev.user.authProvider) && prev.isAuthenticated
            ? buildCleanCustomerDefaults(INITIAL_PROTOTYPE_STATE)
            : prev
        );
        return;
      }

      currentAuthUid = firebaseUser.uid;
      const authProvider = resolveFirebaseAuthProvider(firebaseUser);
      const fallbackEmail =
        firebaseUser.email?.trim() ||
        firebaseUser.providerData?.find((p) => Boolean(p?.email))?.email?.trim() ||
        '';
      const fallbackName =
        firebaseUser.displayName?.trim() ||
        fallbackEmail.split('@')[0]?.trim() ||
        'JEENEX Creator';

      const initialScopedUid = createScopedUserId(firebaseUser.uid);
      const initialExistingOrDefault = loadPrototypeState(
        INITIAL_PROTOTYPE_STATE,
        initialScopedUid
      );

      // Immediately open the Dashboard once Firebase Auth confirms the user,
      // rather than stalling on slow mobile/Android WebView backend sync requests.
      setPersisted((prev) => ({
        ...initialExistingOrDefault,
        ...(prev.user.uid === initialScopedUid && prev.isAuthenticated ? prev : {}),
        isAuthenticated: true,
        user: {
          ...initialExistingOrDefault.user,
          uid: initialScopedUid,
          name: fallbackName,
          contact: fallbackEmail || initialExistingOrDefault.user.contact,
          email: fallbackEmail,
          avatarUrl: firebaseUser.photoURL ?? initialExistingOrDefault.user.avatarUrl,
          authProvider,
          emailVerified: firebaseUser.emailVerified,
        },
      }));
      setScreenStack((prev) =>
        prev.length === 1 && (prev[0] === 'auth' || prev[0] === 'splash')
          ? [initialExistingOrDefault.settings.defaultStartScreen]
          : prev
      );

      void (async () => {
        let profile = {
          uid: firebaseUser.uid,
          displayName: fallbackName,
          email: fallbackEmail,
          photoURL: firebaseUser.photoURL ?? null,
        };

        try {
          const synced = await syncUserProfileOnLogin(firebaseUser);
          profile = synced.profile;
        } catch {
          // Keep syncing backend connections even if client-side users/{uid} write fails
        }

        if (disposed || currentAuthUid !== firebaseUser.uid) return;

        const scopedUid = createScopedUserId(profile.uid);
        const existingOrDefault = loadPrototypeState(
          INITIAL_PROTOTYPE_STATE,
          scopedUid
        );

        const fetchConnectionsWithRetry = async () => {
          const initialIdToken = await firebaseUser.getIdToken(
            Boolean(recentOAuthReturnRef.current)
          );
          const first =
            await fetchPlatformConnectionsWithStatusFromBackend(initialIdToken);
          if (first.ok) {
            return first;
          }
          const shouldRetry =
            recentOAuthReturnRef.current?.status === 'connected' ||
            first.statusCode === 401 ||
            !first.statusCode ||
            first.statusCode >= 500;
          if (!shouldRetry) {
            return first;
          }
          let latestResult: Awaited<
            ReturnType<typeof fetchPlatformConnectionsWithStatusFromBackend>
          > = first;
          for (const delayMs of [1500, 3500]) {
            await new Promise((resolve) => window.setTimeout(resolve, delayMs));
            const refreshedIdToken = await firebaseUser.getIdToken(true);
            const attempt =
              await fetchPlatformConnectionsWithStatusFromBackend(refreshedIdToken);
            latestResult = attempt;
            if (attempt.ok) {
              return attempt;
            }
          }
          return latestResult;
        };

        const [cloudJobs, connectionResult, cloudLiveHistory] = await Promise.all([
          fetchUserPublishingJobsFromCloud(scopedUid),
          fetchConnectionsWithRetry(),
          fetchRealLiveHistoryFromBackend(),
        ]);

        let effectiveCloudJobs = cloudJobs;
        const nowMs = Date.now();
        const candidateJobsForSync = effectiveCloudJobs ?? existingOrDefault.publishingJobs;
        const hasDueLocalRestageIg = candidateJobsForSync.some(
          (job) =>
            job.userId === scopedUid &&
            job.instagramContent.enabled &&
            job.instagramScheduleFallback !== 'reminder' &&
            !job.videoFileReference.temporaryMediaUrl?.trim() &&
            Boolean(job.videoFileReference.deviceMediaId) &&
            ((job.platformStatuses.instagram === 'scheduled' &&
              Boolean(job.scheduledAt && Date.parse(job.scheduledAt) <= nowMs + 60_000)) ||
              (job.platformStatuses.instagram === 'failed' &&
                job.retryInformation.instagram.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING'))
        );

        if (hasDueLocalRestageIg) {
          const restaged = await restageAndPublishDueInstagramJobsFromIndexedDb(
            scopedUid,
            candidateJobsForSync
          ).catch(() => null);
          if (restaged && restaged.length > 0) {
            effectiveCloudJobs = restaged;
          }
        } else {
          const hasOverdueScheduledIg = Boolean(
            effectiveCloudJobs?.some(
              (job) =>
                job.platformStatuses.instagram === 'scheduled' &&
                job.platformScheduleTypes?.instagram === 'backend_scheduler' &&
                Boolean(job.scheduledAt && Date.parse(job.scheduledAt) <= nowMs)
            )
          );
          if (hasOverdueScheduledIg) {
            const caughtUp = await catchUpDueInstagramJobsViaBackend().catch(() => null);
            if (caughtUp && caughtUp.jobs.length > 0) {
              effectiveCloudJobs = caughtUp.jobs;
            }
          }
        }

        const mergedJobs = effectiveCloudJobs
          ? mergeJobs(existingOrDefault.publishingJobs, effectiveCloudJobs)
          : existingOrDefault.publishingJobs;
        const mappedCloudLiveHistory = (cloudLiveHistory ?? []).map(
          mapLiveSessionHistoryToUiItem
        );
        const mergedLiveHistory = mergeLiveHistory(
          existingOrDefault.history,
          mappedCloudLiveHistory
        );

        const backendConnections = connectionResult.ok
          ? connectionResult.connections
          : null;
        const backendFetchError = connectionResult.ok ? null : connectionResult.reason;
        const oauthReturnHint = recentOAuthReturnRef.current;

        const nextYouTubeAccount = reconcilePlatformAccountAfterSync({
          platformId: 'youtube',
          fallbackAccount: existingOrDefault.platforms.youtube,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: oauthReturnHint,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.youtube ?? null,
        });
        const nextFacebookAccount = reconcilePlatformAccountAfterSync({
          platformId: 'facebook',
          fallbackAccount: existingOrDefault.platforms.facebook,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: oauthReturnHint,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.facebook ?? null,
        });
        const nextInstagramAccount = reconcilePlatformAccountAfterSync({
          platformId: 'instagram',
          fallbackAccount: existingOrDefault.platforms.instagram,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: oauthReturnHint,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.instagram ?? null,
        });

        if (nextYouTubeAccount.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.youtube;
        }
        if (nextFacebookAccount.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.facebook;
        }
        if (nextInstagramAccount.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.instagram;
        }

        if (disposed || currentAuthUid !== firebaseUser.uid) return;

        setPersisted({
          ...existingOrDefault,
          isAuthenticated: true,
          platforms: {
            ...existingOrDefault.platforms,
            youtube: nextYouTubeAccount,
            facebook: nextFacebookAccount,
            instagram: nextInstagramAccount,
          },
          history: mergedLiveHistory,
          publishingJobs: mergedJobs,
          contentLibrary: mergedJobs.map(buildContentLibraryFromJob),
          user: {
            ...existingOrDefault.user,
            uid: scopedUid,
            name: profile.displayName,
            contact: profile.email || existingOrDefault.user.contact,
            email: profile.email,
            avatarUrl: profile.photoURL ?? undefined,
            authProvider,
            emailVerified: firebaseUser.emailVerified,
          },
        });
        setScreenStack((prev) =>
          prev.length === 1 && (prev[0] === 'auth' || prev[0] === 'splash')
            ? [existingOrDefault.settings.defaultStartScreen]
            : prev
        );

        const connectAllSession = readConnectAllSession();
        if (
          connectAllSession?.active &&
          (!connectAllSession.userId || connectAllSession.userId === scopedUid)
        ) {
          setConnectAllSkipped(connectAllSession.skipped);
          setConnectAllModalOpen(true);
          if (nextFacebookAccount.status === 'connected' && getBackendApiBaseUrl()) {
            void fetchFacebookPagesFromBackend()
              .then((res) => setFacebookPages(res.pages))
              .catch(() => undefined);
          }
        }

        if (oauthReturnHint?.status === 'connected') {
          if (!connectionResult.ok) {
            setToastMessage(
              `Authorized ${oauthReturnHint.platform}, but backend connection sync failed: ${connectionResult.reason}`
            );
          } else {
            const syncedConn = connectionResult.connections.find(
              (c) => c.platform === oauthReturnHint.platform
            );
            if (syncedConn && syncedConn.connectionStatus !== 'connected') {
              const mismatchNote =
                nextYouTubeAccount.id === oauthReturnHint.platform
                  ? nextYouTubeAccount.note
                  : nextFacebookAccount.id === oauthReturnHint.platform
                    ? nextFacebookAccount.note
                    : nextInstagramAccount.note;
              if (mismatchNote) {
                lastOAuthErrorByPlatformRef.current[oauthReturnHint.platform] =
                  mismatchNote;
              }
              setToastMessage(mismatchNote || syncedConn.note);
            } else {
              recentOAuthReturnRef.current = null;
            }
          }
        }
      })().catch(() => {
        // Keep existing state safely if auth initialization fails offline
      });
    });

    void testFirestoreConnection();

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  const lastClientCatchUpMsRef = useRef(0);
  const scheduledIgWakeTargetCount = persisted.publishingJobs.filter(
    (job) =>
      (job.platformStatuses.instagram === 'scheduled' &&
        job.platformScheduleTypes?.instagram === 'backend_scheduler' &&
        Boolean(job.scheduledAt)) ||
      (job.platformStatuses.instagram === 'failed' &&
        job.retryInformation.instagram.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING' &&
        Boolean(job.videoFileReference.deviceMediaId))
  ).length;

  useEffect(() => {
    if (
      !persisted.isAuthenticated ||
      scheduledIgWakeTargetCount === 0 ||
      !getBackendApiBaseUrl()
    ) {
      return;
    }

    const runCatchUpIfDue = () => {
      if (document.visibilityState === 'hidden') return;
      const nowMs = Date.now();
      const hasDueJob = persisted.publishingJobs.some(
        (job) =>
          (job.platformStatuses.instagram === 'scheduled' &&
            job.platformScheduleTypes?.instagram === 'backend_scheduler' &&
            Boolean(job.scheduledAt && Date.parse(job.scheduledAt) <= nowMs + 60_000)) ||
          (job.platformStatuses.instagram === 'failed' &&
            job.retryInformation.instagram.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING' &&
            Boolean(job.videoFileReference.deviceMediaId))
      );
      if (!hasDueJob) return;
      if (nowMs - lastClientCatchUpMsRef.current < 45_000) return;
      lastClientCatchUpMsRef.current = nowMs;

      void (async () => {
        const restagedJobs = await restageAndPublishDueInstagramJobsFromIndexedDb(
          persisted.user.uid,
          persisted.publishingJobs
        ).catch(() => persisted.publishingJobs);

        const caughtUp = await catchUpDueInstagramJobsViaBackend().catch(() => null);
        const updates =
          caughtUp && caughtUp.jobs.length > 0
            ? caughtUp.jobs
            : restagedJobs !== persisted.publishingJobs
              ? restagedJobs
              : [];

        if (updates.length > 0) {
          setPersisted((prev) => {
            const nextJobs = mergeJobs(prev.publishingJobs, updates);
            return {
              ...prev,
              publishingJobs: nextJobs,
              contentLibrary: nextJobs.map(buildContentLibraryFromJob),
            };
          });
        }
      })();
    };

    runCatchUpIfDue();
    const interval = window.setInterval(runCatchUpIfDue, 60_000);
    window.addEventListener('focus', runCatchUpIfDue);
    document.addEventListener('visibilitychange', runCatchUpIfDue);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', runCatchUpIfDue);
      document.removeEventListener('visibilitychange', runCatchUpIfDue);
    };
  }, [
    persisted.isAuthenticated,
    persisted.publishingJobs,
    persisted.user.uid,
    scheduledIgWakeTargetCount,
  ]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const navigateTo = useCallback((nextScreen: AppScreen) => {
    if (nextScreen !== 'upload_video' && nextScreen !== 'upload_shorts') {
      setDraftToResume(null);
    }
    setScreenStack((prev) => {
      if (prev[prev.length - 1] === nextScreen) return prev;
      return [...prev, nextScreen];
    });
    window.scrollTo({top: 0, behavior: 'auto'});
  }, []);

  const handleBack = useCallback(() => {
    setScreenStack((prev) => {
      if (prev.length <= 1) return ['dashboard'];
      return prev.slice(0, -1);
    });
    window.scrollTo({top: 0, behavior: 'auto'});
  }, []);

  const handleSplashContinue = useCallback(() => {
    setScreenStack((prev) => {
      if (prev[prev.length - 1] !== 'splash') return prev;
      if (persisted.isAuthenticated) {
        return [persisted.settings.defaultStartScreen];
      }
      return ['auth'];
    });
  }, [persisted.isAuthenticated, persisted.settings.defaultStartScreen]);

  const handleGoogleAuthenticated = (
    identity: GoogleIdentityProfile,
    isNewUser: boolean
  ) => {
    const authProvider = identity.authProvider ?? 'google';
    const scopedUid = createScopedUserId(identity.googleSub);
    const existingOrDefault = loadPrototypeState(INITIAL_PROTOTYPE_STATE, scopedUid);
    setFacebookPages([]);
    setConnectModalPlatform(null);
    setDraftToResume(null);
    setLiveEligibility(null);
    lastOAuthErrorByPlatformRef.current = {};

    setPersisted({
      ...existingOrDefault,
      isAuthenticated: true,
      platforms: sanitizePlatformsForCustomer(existingOrDefault.platforms),
      history: filterRealHistoryItems(existingOrDefault.history),
      user: {
        ...existingOrDefault.user,
        uid: scopedUid,
        name: identity.name,
        contact: identity.email,
        email: identity.email,
        avatarUrl: identity.avatarUrl,
        authProvider,
        emailVerified: identity.emailVerified,
      },
    });
    setScreenStack([existingOrDefault.settings.defaultStartScreen]);
    showToast(
      isNewUser
        ? `JEENEX LIVE account created for ${identity.name}`
        : authProvider === 'google'
          ? `Signed in with Google as ${identity.name}`
          : `Signed in as ${identity.name}`
    );
  };

  const handleEnterPrototypePreview = () => {
    setScreenStack([persisted.settings.defaultStartScreen]);
    showToast('Opened Creator Studio preview (Google OAuth not configured)');
  };

  const handleConfirmConnect = (platformId: PlatformId, accountHandle: string) => {
    setPersisted((prev) => ({
      ...prev,
      platforms: {
        ...prev.platforms,
        [platformId]: {
          ...prev.platforms[platformId],
          status: 'connected',
          accountHandle,
        },
      },
    }));
    setStudioConfig((prev) => ({
      ...prev,
      selectedPlatforms: {
        ...prev.selectedPlatforms,
        [platformId]: true,
      },
    }));
    setConnectModalPlatform(null);
    showToast(`${persisted.platforms[platformId].name} linked (${accountHandle})`);
  };

  const handleStartInstagramOAuth = useCallback(async (): Promise<string | null> => {
    delete lastOAuthErrorByPlatformRef.current.instagram;
    try {
      const {authorizeUrl} = await startInstagramOAuthFromBackend();
      window.location.assign(authorizeUrl);
      return null;
    } catch (error) {
      return error instanceof Error
        ? error.message
        : 'Unable to start Instagram authorization.';
    }
  }, []);

  const handleStartYouTubeOAuth = useCallback(async (): Promise<string | null> => {
    delete lastOAuthErrorByPlatformRef.current.youtube;
    try {
      const {authorizeUrl} = await startYouTubeOAuthFromBackend();
      window.location.assign(authorizeUrl);
      return null;
    } catch (error) {
      return error instanceof Error
        ? error.message
        : 'Unable to start YouTube channel authorization.';
    }
  }, []);

  const handleStartFacebookOAuth = useCallback(
    async (scopeMode?: FacebookOAuthScopeMode): Promise<string | null> => {
      delete lastOAuthErrorByPlatformRef.current.facebook;
      try {
        const {authorizeUrl} = await startFacebookOAuthFromBackend(scopeMode);
        window.location.assign(authorizeUrl);
        return null;
      } catch (error) {
        return error instanceof Error
          ? error.message
          : 'Unable to start Facebook Page authorization.';
      }
    },
    []
  );

  const handleRefreshPlatformConnections = useCallback(async () => {
    if (isRefreshingConnections) return;
    if (!getBackendApiBaseUrl()) {
      setToastMessage('Backend API URL is not configured.');
      return;
    }
    const hasFirebaseSession = Boolean(getFirebaseAuth()?.currentUser);
    if (!isCustomerFirebaseSession(persisted.user.authProvider) && !hasFirebaseSession) {
      setToastMessage('Please sign in first to sync connected platforms.');
      return;
    }
    setIsRefreshingConnections(true);
    try {
      let connectionResult = await fetchPlatformConnectionsWithStatusFromBackend(
        undefined,
        {forceRefresh: true}
      );

      // Non-destructively refresh live Meta permissions if Facebook is connected
      const fbConnectedNow =
        connectionResult.ok &&
        connectionResult.connections.some(
          (c) => c.platform === 'facebook' && c.connectionStatus === 'connected'
        );
      if (fbConnectedNow && connectionResult.ok) {
        try {
          const refreshedFb = await verifyFacebookPermissionsFromBackend();
          connectionResult = {
            ok: true,
            connections: connectionResult.connections.map((c) =>
              c.platform === 'facebook' ? refreshedFb.connection : c
            ),
          };
          setFacebookPages(refreshedFb.pages);
        } catch {
          // Keep existing connection snapshot cleanly on transient Meta Graph errors
        }
      }

      const backendConnections = connectionResult.ok
        ? connectionResult.connections
        : null;
      const backendFetchError = connectionResult.ok ? null : connectionResult.reason;

      setPersisted((prev) => {
        const nextYouTube = reconcilePlatformAccountAfterSync({
          platformId: 'youtube',
          fallbackAccount: prev.platforms.youtube,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: recentOAuthReturnRef.current,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.youtube ?? null,
        });
        const nextFacebook = reconcilePlatformAccountAfterSync({
          platformId: 'facebook',
          fallbackAccount: prev.platforms.facebook,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: recentOAuthReturnRef.current,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.facebook ?? null,
        });
        const nextInstagram = reconcilePlatformAccountAfterSync({
          platformId: 'instagram',
          fallbackAccount: prev.platforms.instagram,
          backendConnections,
          backendFetchError,
          recentOAuthReturn: recentOAuthReturnRef.current,
          preservedOAuthError: lastOAuthErrorByPlatformRef.current.instagram ?? null,
        });

        if (nextYouTube.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.youtube;
        }
        if (nextFacebook.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.facebook;
        }
        if (nextInstagram.status === 'connected') {
          delete lastOAuthErrorByPlatformRef.current.instagram;
        }

        setConnectModalPlatform((curr) => {
          if (!curr) return curr;
          if (curr.id === 'youtube') return nextYouTube;
          if (curr.id === 'facebook') return nextFacebook;
          return nextInstagram;
        });

        return {
          ...prev,
          platforms: {
            ...prev.platforms,
            youtube: nextYouTube,
            facebook: nextFacebook,
            instagram: nextInstagram,
          },
        };
      });

      if (!connectionResult.ok) {
        setToastMessage(`Connection refresh failed: ${connectionResult.reason}`);
      } else {
        recentOAuthReturnRef.current = null;
        const fbConnected = connectionResult.connections.some(
          (c) => c.platform === 'facebook' && c.connectionStatus === 'connected'
        );
        if (fbConnected) {
          fetchFacebookPagesFromBackend()
            .then((res) => setFacebookPages(res.pages))
            .catch(() => undefined);
        } else {
          setFacebookPages([]);
        }
        setToastMessage('Platform connection status refreshed from backend');
      }
    } finally {
      setIsRefreshingConnections(false);
    }
  }, [isRefreshingConnections, persisted.user.authProvider]);

  const handleOpenConnectModal = useCallback(
    (platform: PlatformAccount) => {
      setConnectModalPlatform(platform);
      if (platform.id === 'facebook' && getBackendApiBaseUrl()) {
        setIsLoadingBackendCapabilities(true);
        void fetchBackendStatusCapabilities()
          .then((caps) => setBackendCapabilities(caps))
          .finally(() => setIsLoadingBackendCapabilities(false));
      }
      if (
        platform.id === 'facebook' &&
        platform.status === 'connected' &&
        getBackendApiBaseUrl() &&
        isCustomerFirebaseSession(persisted.user.authProvider)
      ) {
        setIsLoadingFacebookPages(true);
        void fetchFacebookPagesFromBackend()
          .then((res) => {
            setFacebookPages(res.pages);
          })
          .catch(() => {
            setFacebookPages([]);
          })
          .finally(() => {
            setIsLoadingFacebookPages(false);
          });
      } else if (platform.id === 'facebook') {
        setFacebookPages([]);
      }
    },
    [persisted.user.authProvider]
  );

  const handleOpenConnectAll = useCallback(() => {
    setConnectAllModalOpen(true);
    if (getBackendApiBaseUrl() && !backendCapabilities) {
      setIsLoadingBackendCapabilities(true);
      void fetchBackendStatusCapabilities()
        .then((caps) => setBackendCapabilities(caps))
        .finally(() => setIsLoadingBackendCapabilities(false));
    }
    if (
      persisted.platforms.facebook.status === 'connected' &&
      getBackendApiBaseUrl() &&
      isCustomerFirebaseSession(persisted.user.authProvider)
    ) {
      void fetchFacebookPagesFromBackend()
        .then((res) => setFacebookPages(res.pages))
        .catch(() => undefined);
    }
  }, [
    backendCapabilities,
    persisted.platforms.facebook.status,
    persisted.user.authProvider,
  ]);

  const handleSkipConnectAllPlatform = useCallback(
    (platformId: PlatformId) => {
      setConnectAllSkipped((prev) => {
        const next = prev.includes(platformId) ? prev : [...prev, platformId];
        persistConnectAllSession({
          active: true,
          skipped: next,
          userId: persisted.user.uid,
        });
        return next;
      });
    },
    [persisted.user.uid]
  );

  const handleStartOAuthFromConnectAll = useCallback(
    async (platformId: PlatformId): Promise<string | null> => {
      if (platformId === 'youtube') {
        return handleStartYouTubeOAuth();
      }
      if (platformId === 'instagram') {
        return handleStartInstagramOAuth();
      }
      let caps = backendCapabilities;
      if (!caps && getBackendApiBaseUrl()) {
        caps = await fetchBackendStatusCapabilities();
        if (caps) setBackendCapabilities(caps);
      }
      let mode: FacebookOAuthScopeMode | undefined;
      if (caps) {
        if (caps.facebookLoginConfigIdEnabled && !caps.facebookConfigIdConflict) {
          mode = 'config';
        } else if (caps.facebookCustomScopesConfigured) {
          if (caps.effectiveFacebookScopes.includes('publish_video')) {
            mode = 'full';
          } else if (caps.effectiveFacebookScopes.includes('pages_manage_posts')) {
            mode = 'publishing';
          } else {
            mode = 'discovery';
          }
        }
      }
      return handleStartFacebookOAuth(mode);
    },
    [
      backendCapabilities,
      handleStartFacebookOAuth,
      handleStartInstagramOAuth,
      handleStartYouTubeOAuth,
    ]
  );

  const handleCloseConnectAll = useCallback(() => {
    clearConnectAllSession();
    setConnectAllSkipped([]);
    setConnectAllModalOpen(false);
  }, []);

  const handleSelectFacebookPage = useCallback(async (pageId: string) => {
    const result = await selectFacebookPageFromBackend(pageId);
    setFacebookPages(result.pages);
    setPersisted((prev) => {
      const updatedFacebook: PlatformAccount = {
        ...prev.platforms.facebook,
        accountId: result.connection.accountId,
        profilePictureUrl: result.connection.profilePictureUrl ?? null,
        status:
          result.connection.connectionStatus === 'connected'
            ? 'connected'
            : 'disconnected',
        accountHandle: result.connection.accountName || 'Facebook Page',
        scopes: Array.isArray(result.connection.grantedScopes)
          ? result.connection.grantedScopes
          : prev.platforms.facebook.scopes,
        facebookCapabilities: result.connection.facebookCapabilities,
        note: result.connection.note,
      };
      setConnectModalPlatform((curr) =>
        curr?.id === 'facebook' ? updatedFacebook : curr
      );
      return {
        ...prev,
        platforms: {
          ...prev.platforms,
          facebook: updatedFacebook,
        },
      };
    });
    setToastMessage(
      `Active Facebook Page switched to ${result.connection.accountName || pageId}`
    );
  }, []);

  const handleVerifyFacebookPermissions = useCallback(async () => {
    if (isVerifyingFacebookPermissions) return;
    setIsVerifyingFacebookPermissions(true);
    try {
      const result = await verifyFacebookPermissionsFromBackend();
      setFacebookPages(result.pages);
      setPersisted((prev) => {
        const nextFacebook = reconcilePlatformAccountAfterSync({
          platformId: 'facebook',
          fallbackAccount: prev.platforms.facebook,
          backendConnections: [result.connection],
          backendFetchError: null,
          recentOAuthReturn: null,
          preservedOAuthError: null,
        });
        setConnectModalPlatform((curr) =>
          curr?.id === 'facebook' ? nextFacebook : curr
        );
        return {
          ...prev,
          platforms: {
            ...prev.platforms,
            facebook: nextFacebook,
          },
        };
      });
      if (result.tokenExpired) {
        setToastMessage('Facebook OAuth session expired or was revoked. Reconnect your Page.');
      } else if (result.connection.facebookCapabilities?.canPublishVideos) {
        setToastMessage('Meta confirmed Facebook Page publishing permissions (pages_manage_posts).');
      } else {
        setToastMessage(
          'Meta permissions verified: Page discovery only — pages_manage_posts is not granted yet.'
        );
      }
    } catch (error) {
      setToastMessage(
        error instanceof Error
          ? error.message
          : 'Failed to verify Facebook Page permissions.'
      );
    } finally {
      setIsVerifyingFacebookPermissions(false);
    }
  }, [isVerifyingFacebookPermissions]);

  const handleDisconnectPlatform = (platformId: PlatformId) => {
    if (
      platformId === 'youtube' &&
      getBackendApiBaseUrl() &&
      isCustomerFirebaseSession(persisted.user.authProvider)
    ) {
      void disconnectYouTubeFromBackend()
        .then((outcome) => {
          setPersisted((prev) => ({
            ...prev,
            platforms: {
              ...prev.platforms,
              youtube: {
                ...prev.platforms.youtube,
                accountId: null,
                profilePictureUrl: null,
                status: 'disconnected',
                connectionState: 'disconnected',
                isExpired: false,
                accountHandle: 'Not Connected',
                note: outcome.connection.note,
              },
            },
          }));
          setStudioConfig((prev) => ({
            ...prev,
            selectedPlatforms: {
              ...prev.selectedPlatforms,
              youtube: false,
            },
          }));
          showToast('YouTube channel disconnected and OAuth tokens cleared');
        })
        .catch((error) => {
          showToast(
            error instanceof Error
              ? error.message
              : 'Failed to disconnect YouTube channel'
          );
        });
      return;
    }

    if (
      platformId === 'facebook' &&
      getBackendApiBaseUrl() &&
      isCustomerFirebaseSession(persisted.user.authProvider)
    ) {
      void disconnectFacebookFromBackend()
        .then((outcome) => {
          setFacebookPages([]);
          setPersisted((prev) => ({
            ...prev,
            platforms: {
              ...prev.platforms,
              facebook: {
                ...prev.platforms.facebook,
                accountId: null,
                profilePictureUrl: null,
                status: 'disconnected',
                connectionState: 'disconnected',
                isExpired: false,
                accountHandle: 'Not Connected',
                note: outcome.connection.note,
              },
            },
          }));
          setStudioConfig((prev) => ({
            ...prev,
            selectedPlatforms: {
              ...prev.selectedPlatforms,
              facebook: false,
            },
          }));
          showToast('Facebook Page disconnected and OAuth tokens cleared');
        })
        .catch((error) => {
          showToast(
            error instanceof Error
              ? error.message
              : 'Failed to disconnect Facebook Page'
          );
        });
      return;
    }

    if (
      platformId === 'instagram' &&
      getBackendApiBaseUrl() &&
      isCustomerFirebaseSession(persisted.user.authProvider)
    ) {
      void disconnectInstagramFromBackend()
        .then((outcome) => {
          setPersisted((prev) => ({
            ...prev,
            platforms: {
              ...prev.platforms,
              instagram: {
                ...prev.platforms.instagram,
                accountId: null,
                profilePictureUrl: null,
                status: 'disconnected',
                connectionState: 'disconnected',
                isExpired: false,
                accountHandle: 'Not Connected',
                note: outcome.connection.note,
              },
            },
          }));
          setStudioConfig((prev) => ({
            ...prev,
            selectedPlatforms: {
              ...prev.selectedPlatforms,
              instagram: false,
            },
          }));
          showToast('Instagram disconnected and OAuth token cleared');
        })
        .catch((error) => {
          showToast(
            error instanceof Error
              ? error.message
              : 'Failed to disconnect Instagram account'
          );
        });
      return;
    }

    setPersisted((prev) => ({
      ...prev,
      platforms: {
        ...prev.platforms,
        [platformId]: {
          ...prev.platforms[platformId],
          status: 'disconnected',
          connectionState: 'disconnected',
          isExpired: false,
          accountHandle: 'Not Connected',
        },
      },
    }));
    setStudioConfig((prev) => ({
      ...prev,
      selectedPlatforms: {
        ...prev.selectedPlatforms,
        [platformId]: false,
      },
    }));
    showToast(`${persisted.platforms[platformId].name} disconnected`);
  };

  const teardownLiveMediaTransport = useCallback(() => {
    if (liveCaptionerRef.current) {
      liveCaptionerRef.current.stop();
      liveCaptionerRef.current = null;
    }
    if (liveRecorderRef.current) {
      try {
        if (liveRecorderRef.current.state !== 'inactive') {
          liveRecorderRef.current.stop();
        }
      } catch {
        // Ignore recorder stop error
      }
      liveRecorderRef.current = null;
    }
    if (liveCompositeRef.current) {
      liveCompositeRef.current.dispose();
      liveCompositeRef.current = null;
    }
    if (liveWsRef.current) {
      try {
        if (
          liveWsRef.current.readyState === WebSocket.OPEN ||
          liveWsRef.current.readyState === WebSocket.CONNECTING
        ) {
          liveWsRef.current.close(1000, 'Broadcast finished');
        }
      } catch {
        // Ignore WS close error
      }
      liveWsRef.current = null;
    }
    if (dualRecorderRef.current) {
      dualRecorderRef.current.dispose();
      dualRecorderRef.current = null;
    }
    setDualRecordingActive(false);
    setDualRecordingLabel(null);
    if (liveMediaStreamRef.current) {
      stopMediaStreamTracks(liveMediaStreamRef.current);
      liveMediaStreamRef.current = null;
      setLiveMediaStream(null);
    }
    setLiveWsState('closed');
    liveWsChunksSentRef.current = 0;
    lastWsChunksUiSyncMsRef.current = 0;
    wsBackpressureThrottledRef.current = false;
    setLiveWsChunksSent(0);
    setLiveCaptionText('');
    setCaptionStatus('idle');
    setCaptionError(null);
    setLiveComments([]);
    setLiveChatAvailability(null);
    ytChatPageTokenRef.current = null;
  }, []);

  const studioTrackStatesRef = useRef({
    micEnabled: studioConfig.micEnabled,
    cameraEnabled: studioConfig.cameraEnabled,
  });
  studioTrackStatesRef.current = {
    micEnabled: studioConfig.micEnabled,
    cameraEnabled: studioConfig.cameraEnabled,
  };

  const dualFormatEnabled = Boolean(studioConfig.dualFormatRecording?.enabled);
  const dualFormatQuality = studioConfig.dualFormatRecording?.quality ?? '1080p';

  const acquireStudioCamera = useCallback(async () => {
    setIsAcquiringCamera(true);
    setLiveCameraError(null);
    if (liveMediaStreamRef.current) {
      stopMediaStreamTracks(liveMediaStreamRef.current);
      liveMediaStreamRef.current = null;
      setLiveMediaStream(null);
    }
    try {
      const stream = dualFormatEnabled
        ? await acquireDualFormatCameraMicStream({
            dualQuality: dualFormatQuality,
            liveResolution: studioConfig.resolution,
            cameraFacing: studioConfig.cameraFacing,
            micEnabled: studioTrackStatesRef.current.micEnabled,
            cameraEnabled: studioTrackStatesRef.current.cameraEnabled,
          })
        : await acquireCameraMicStream({
            resolution: studioConfig.resolution,
            aspectRatio: studioConfig.aspectRatio,
            cameraFacing: studioConfig.cameraFacing,
            micEnabled: studioTrackStatesRef.current.micEnabled,
            cameraEnabled: studioTrackStatesRef.current.cameraEnabled,
          });
      liveMediaStreamRef.current = stream;
      setLiveMediaStream(stream);
    } catch (error) {
      setLiveCameraError(
        error instanceof Error
          ? error.message
          : 'Unable to access camera and microphone.'
      );
    } finally {
      setIsAcquiringCamera(false);
    }
  }, [
    dualFormatEnabled,
    dualFormatQuality,
    studioConfig.resolution,
    studioConfig.aspectRatio,
    studioConfig.cameraFacing,
  ]);

  const refreshLiveEligibility = useCallback(async (forceRelay = false) => {
    if (!isCustomerFirebaseSession(persisted.user.authProvider) || !getBackendApiBaseUrl()) {
      setLiveEligibility(null);
      return;
    }
    setIsCheckingEligibility(true);
    try {
      const result = await fetchLiveEligibility({
        facebookPageId: persisted.platforms.facebook.accountId,
        refreshRelay: forceRelay,
      });
      setLiveEligibility(result);
    } catch {
      // Keep prior snapshot or allow explicit Start attempt to report exact error
    } finally {
      setIsCheckingEligibility(false);
    }
  }, [persisted.user.authProvider, persisted.platforms.facebook.accountId]);

  useEffect(() => {
    if (currentScreen === 'studio') {
      void acquireStudioCamera();
      void refreshLiveEligibility(false);
      return;
    }
    if (currentScreen !== 'broadcast' && liveMediaStreamRef.current) {
      teardownLiveMediaTransport();
    }
  }, [
    currentScreen,
    acquireStudioCamera,
    refreshLiveEligibility,
    teardownLiveMediaTransport,
  ]);

  useEffect(() => {
    if (currentScreen !== 'studio' && currentScreen !== 'broadcast') return;
    applyStreamTrackStates(liveMediaStreamRef.current, {
      micEnabled: studioConfig.micEnabled,
      cameraEnabled: studioConfig.cameraEnabled,
    });
    liveCompositeRef.current?.setState({
      cameraEnabled: studioConfig.cameraEnabled,
      micEnabled: studioConfig.micEnabled,
      facing: studioConfig.cameraFacing,
      overlayEnabled,
      overlayText,
      captionEnabled,
      captionText: liveCaptionText,
      captionLanguage,
      captionTextSize,
      captionStyle,
    });
    dualRecorderRef.current?.setCameraEnabled(studioConfig.cameraEnabled);
    dualRecorderRef.current?.setFacing(studioConfig.cameraFacing);
  }, [
    currentScreen,
    studioConfig.micEnabled,
    studioConfig.cameraEnabled,
    studioConfig.cameraFacing,
    overlayEnabled,
    overlayText,
    captionEnabled,
    liveCaptionText,
    captionLanguage,
    captionTextSize,
    captionStyle,
  ]);

  const pollCommentsForSession = useCallback(async (sessionId: string) => {
    try {
      const res = await fetchLiveComments(sessionId, {
        youtubePageToken: ytChatPageTokenRef.current,
      });
      if (res.nextYouTubePageToken) {
        ytChatPageTokenRef.current = res.nextYouTubePageToken;
      }
      setLiveChatAvailability(res.availability);
      if (res.comments.length > 0) {
        setLiveComments((prev) => {
          const map = new Map<string, LiveChatComment>();
          for (const item of prev) map.set(item.id, item);
          for (const item of res.comments) map.set(item.id, item);
          return Array.from(map.values())
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
            .slice(-200);
        });
      }
    } catch {
      // Keep polling cleanly without interrupting broadcast
    }
  }, []);

  useEffect(() => {
    if (currentScreen !== 'broadcast' || !activeLiveSession?.sessionId) {
      return;
    }
    const sessionId = activeLiveSession.sessionId;
    void pollCommentsForSession(sessionId);
    const timer = window.setInterval(() => {
      void pollLiveSessionOnBackend(sessionId)
        .then((updated) => {
          setActiveLiveSession(updated);
        })
        .catch(() => {
          // Next poll retries cleanly
        });
      void pollCommentsForSession(sessionId);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [currentScreen, activeLiveSession?.sessionId, pollCommentsForSession]);

  // Strict AI Speech Recognition Worker (only runs when Auto Caption & Mic are active during live broadcast)
  useEffect(() => {
    if (
      currentScreen !== 'broadcast' ||
      !captionEnabled ||
      !studioConfig.micEnabled ||
      !liveMediaStreamRef.current
    ) {
      if (liveCaptionerRef.current) {
        liveCaptionerRef.current.stop();
        liveCaptionerRef.current = null;
      }
      setCaptionStatus('idle');
      return;
    }

    if (!liveCaptionerRef.current) {
      setCaptionError(null);
      liveCaptionerRef.current = new LiveSpeechCaptioner({
        stream: liveMediaStreamRef.current,
        language: captionLanguage,
        onTranscribeChunk: (payload) => transcribeLiveCaptionAudioViaBackend(payload),
        onCaptionText: (text) => {
          setLiveCaptionText(text);
        },
        onStatusChange: (status) => {
          setCaptionStatus(status);
        },
        onError: (msg) => {
          setCaptionError(msg);
        },
      });
    } else {
      liveCaptionerRef.current.setLanguage(captionLanguage);
    }
  }, [currentScreen, captionEnabled, studioConfig.micEnabled, captionLanguage]);

  useEffect(() => {
    return () => {
      teardownLiveMediaTransport();
    };
  }, [teardownLiveMediaTransport]);

  const handleStartLiveConfirmed = useCallback(async (): Promise<string | null> => {
    const stream = liveMediaStreamRef.current;
    if (!stream) {
      return (
        liveCameraError ||
        'Camera and microphone must be active before starting live broadcast.'
      );
    }
    const baseUrl = getBackendApiBaseUrl();
    if (!baseUrl) {
      return 'Backend API URL (VITE_BACKEND_API_URL) is not configured for live streaming.';
    }

    const targets: Record<PlatformId, boolean> = {
      youtube:
        studioConfig.selectedPlatforms.youtube &&
        persisted.platforms.youtube.status === 'connected',
      facebook:
        studioConfig.selectedPlatforms.facebook &&
        persisted.platforms.facebook.status === 'connected',
      instagram:
        studioConfig.selectedPlatforms.instagram &&
        persisted.platforms.instagram.status === 'connected' &&
        Boolean(liveEligibility?.platforms.instagram.eligible),
    };

    const isAndroidWebView = isAndroidWebViewRuntime();
    const liveProfile = resolveAdaptiveLiveProcessingProfile({
      resolution: studioConfig.resolution,
      aspectRatio: studioConfig.aspectRatio,
      isAndroidWebView,
    });

    try {
      const started = await startLiveSessionOnBackend({
        title: studioConfig.title.trim(),
        description: studioConfig.description.trim(),
        resolution: liveProfile.effectiveResolution,
        aspectRatio: studioConfig.aspectRatio,
        privacyStatus: 'public',
        facebookPageId: persisted.platforms.facebook.accountId,
        platforms: targets,
      });

      const wsUrl = buildLiveWebSocketUrl({
        backendBaseUrl: baseUrl,
        wsPath: started.wsPath,
        sessionId: started.session.sessionId,
        wsTicket: started.wsTicket,
      });

      setLiveWsState('connecting');
      liveWsChunksSentRef.current = 0;
      lastWsChunksUiSyncMsRef.current = 0;
      wsBackpressureThrottledRef.current = false;
      setLiveWsChunksSent(0);
      setLiveWsErrorMessage(null);
      setLiveComments([]);
      setLiveChatAvailability(null);
      ytChatPageTokenRef.current = null;
      setLiveCaptionText('');
      setCaptionError(null);
      if (!overlayText.trim()) {
        setOverlayText(studioConfig.title.trim());
      }

      if (liveCompositeRef.current) {
        liveCompositeRef.current.dispose();
        liveCompositeRef.current = null;
      }

      const compositeController = createLiveCompositeController({
        sourceStream: stream,
        resolution: studioConfig.resolution,
        aspectRatio: studioConfig.aspectRatio,
        captureAspectRatio: studioConfig.dualFormatRecording?.enabled
          ? '16:9'
          : studioConfig.aspectRatio,
        isAndroidWebView,
        initialState: {
          cameraEnabled: studioConfig.cameraEnabled,
          micEnabled: studioConfig.micEnabled,
          facing: studioConfig.cameraFacing,
          overlayEnabled,
          overlayText: overlayText.trim() || studioConfig.title.trim(),
          captionEnabled,
          captionText: '',
          captionLanguage,
          captionTextSize,
          captionStyle,
        },
      });
      liveCompositeRef.current = compositeController;
      const outgoingBroadcastStream = compositeController.getBroadcastStream();

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        liveWsRef.current = ws;
        let settled = false;

        const connectTimeout = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              ws.close();
            } catch {
              // Ignore
            }
            reject(
              new Error('Timed out connecting live video WebSocket to backend relay.')
            );
          }
        }, 12000);

        ws.onopen = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(connectTimeout);
          setLiveWsState('streaming');
          try {
            const recorder = createLiveMediaRecorder({
              stream: outgoingBroadcastStream,
              resolution: studioConfig.resolution,
              aspectRatio: studioConfig.aspectRatio,
              timesliceMs: liveProfile.timesliceMs,
              isAndroidWebView,
              onChunk: (blob) => {
                if (ws.readyState !== WebSocket.OPEN) return;
                const isHeaderChunk = liveWsChunksSentRef.current === 0;
                const bp = evaluateLiveWsBackpressure({
                  bufferedAmount: ws.bufferedAmount,
                  isThrottled: wsBackpressureThrottledRef.current,
                  isHeaderChunk,
                });
                wsBackpressureThrottledRef.current = bp.nextThrottled;
                if (!bp.shouldSend) {
                  const nowWarn = Date.now();
                  if (nowWarn - lastWsBackpressureToastMsRef.current >= 10_000) {
                    lastWsBackpressureToastMsRef.current = nowWarn;
                    showToast(
                      bp.level === 'critical'
                        ? 'Slow network detected — throttling live video upload to keep the app stable.'
                        : 'Network congested — briefly throttling video upload.'
                    );
                  }
                  return;
                }
                ws.send(blob);
                liveWsChunksSentRef.current += 1;
                const nowMs = Date.now();
                if (
                  liveWsChunksSentRef.current === 1 ||
                  nowMs - lastWsChunksUiSyncMsRef.current >= 2000
                ) {
                  lastWsChunksUiSyncMsRef.current = nowMs;
                  setLiveWsChunksSent(liveWsChunksSentRef.current);
                }
              },
              onError: (msg) => {
                setLiveWsErrorMessage(msg);
                setLiveWsState('error');
              },
            });
            liveRecorderRef.current = recorder;
            resolve();
          } catch (recError) {
            reject(
              recError instanceof Error
                ? recError
                : new Error('Unable to start browser MediaRecorder.')
            );
          }
        };

        ws.onmessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data)) as {
              type?: string;
              message?: string;
            };
            if (payload.type === 'relay_error' && payload.message) {
              setLiveWsErrorMessage(payload.message);
              setLiveWsState('error');
            }
          } catch {
            // Ignore non-JSON frames
          }
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(connectTimeout);
            reject(
              new Error('WebSocket connection to live media relay failed.')
            );
          } else {
            setLiveWsState('error');
            setLiveWsErrorMessage('Live video relay WebSocket encountered a transport error.');
          }
        };

        ws.onclose = (ev) => {
          if (!settled) {
            settled = true;
            window.clearTimeout(connectTimeout);
            reject(
              new Error(
                ev.reason || `Live relay WebSocket rejected connection (code ${ev.code}).`
              )
            );
          } else {
            setLiveWsState((curr) => (curr === 'error' ? 'error' : 'closed'));
          }
        };
      }).catch(async (wsError) => {
        await stopLiveSessionOnBackend(started.session.sessionId).catch(() => undefined);
        throw wsError;
      });

      activeLiveThumbnailMediaIdRef.current = null;
      if (studioConfig.liveThumbnail?.file) {
        const thumbFile = studioConfig.liveThumbnail.file;
        const thumbFileName = studioConfig.liveThumbnail.reference.fileName;
        const sessionIdForThumb = started.session.sessionId;
        void saveDeviceMediaFile({
          userId: persisted.user.uid,
          kind: 'thumbnail',
          file: thumbFile,
          fileName: thumbFileName,
          linkedJobId: sessionIdForThumb,
        })
          .then((saved) => {
            if (saved.storedInIndexedDb && saved.mediaId) {
              activeLiveThumbnailMediaIdRef.current = {
                sessionId: sessionIdForThumb,
                mediaId: saved.mediaId,
              };
            }
          })
          .catch(() => undefined);

        void uploadLiveSessionThumbnailViaBackend(sessionIdForThumb, thumbFile)
          .then((outcomes) => {
            const warnings = [
              outcomes.youtube,
              outcomes.facebook,
              outcomes.instagram,
            ]
              .filter((o) => o && !o.uploaded && o.warningMessage)
              .map((o) => o!.warningMessage!);
            if (warnings.length > 0) {
              showToast(warnings[0]);
            }
          })
          .catch((thumbErr) => {
            const warnMsg =
              thumbErr instanceof Error
                ? `Live started, but thumbnail upload reported: ${thumbErr.message}`
                : 'Live started, but custom thumbnail could not be applied.';
            showToast(warnMsg);
          });
      }

      setDualRecordingError(null);
      setLatestDualSavedRecording(null);
      if (studioConfig.dualFormatRecording?.enabled) {
        try {
          const dualCtrl = createDualFormatRecorderController({
            sourceStream: stream,
            requestedQuality: studioConfig.dualFormatRecording.quality,
            minFps: studioConfig.dualFormatRecording.minFps,
            initialFacing: studioConfig.cameraFacing,
            initialCameraEnabled: studioConfig.cameraEnabled,
            sharedVideoElement: compositeController.getSourceVideoElement?.() ?? null,
            isAndroidWebView,
            onError: (msg) => {
              setDualRecordingActive(false);
              setDualRecordingLabel(null);
              setDualRecordingError(msg);
              showToast(msg);
            },
          });
          dualRecorderRef.current = dualCtrl;
          if (dualCtrl.isActive()) {
            const cap = dualCtrl.getCapability();
            setDualRecordingActive(true);
            setDualRecordingLabel(
              `REC 16:9 · ${cap.resolutionLabel} · ${cap.targetFps} FPS`
            );
          } else {
            setDualRecordingActive(false);
            setDualRecordingLabel(null);
          }
        } catch (dualErr) {
          const msg =
            dualErr instanceof Error
              ? dualErr.message
              : 'Simultaneous 16:9 recording failed; live broadcast continues.';
          setDualRecordingActive(false);
          setDualRecordingLabel(null);
          setDualRecordingError(msg);
          showToast(msg);
        }
      }

      setActiveLiveSession(started.session);
      navigateTo('broadcast');
      return null;
    } catch (error) {
      return error instanceof Error
        ? error.message
        : 'Unable to start live broadcast.';
    }
  }, [
    liveCameraError,
    studioConfig,
    persisted.platforms,
    persisted.user.uid,
    liveEligibility,
    overlayEnabled,
    overlayText,
    captionEnabled,
    captionLanguage,
    captionTextSize,
    captionStyle,
    navigateTo,
    showToast,
  ]);

  const handleFlipCameraInLive = useCallback(async () => {
    if (isFlippingCamera || !liveCompositeRef.current) return;
    const nextFacing: 'front' | 'back' =
      studioConfig.cameraFacing === 'front' ? 'back' : 'front';
    setIsFlippingCamera(true);
    try {
      const result = await liveCompositeRef.current.flipCamera(nextFacing);
      liveMediaStreamRef.current = result.previewStream;
      setLiveMediaStream(result.previewStream);
      setStudioConfig((prev) => ({...prev, cameraFacing: nextFacing}));
      dualRecorderRef.current?.setFacing(nextFacing);
      dualRecorderRef.current?.refreshVideoSource();
      if (result.notice) {
        showToast(result.notice);
      } else {
        showToast(
          nextFacing === 'back' ? 'Switched to Back Camera' : 'Switched to Front Camera'
        );
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to switch camera lens cleanly.'
      );
    } finally {
      setIsFlippingCamera(false);
    }
  }, [isFlippingCamera, studioConfig.cameraFacing, showToast]);

  const handleToggleCameraInLive = useCallback(() => {
    setStudioConfig((prev) => ({
      ...prev,
      cameraEnabled: !prev.cameraEnabled,
    }));
  }, []);

  const handleToggleMicInLive = useCallback(() => {
    setStudioConfig((prev) => ({
      ...prev,
      micEnabled: !prev.micEnabled,
    }));
  }, []);

  const handleToggleOverlayInLive = useCallback(() => {
    setOverlayEnabled((prev) => {
      const next = !prev;
      if (next && !overlayText.trim()) {
        setOverlayText(studioConfig.title.trim() || 'JEENEX LIVE');
      }
      return next;
    });
  }, [overlayText, studioConfig.title]);

  const handleToggleCaptionInLive = useCallback(() => {
    setCaptionEnabled((prev) => {
      const next = !prev;
      if (!next) {
        setLiveCaptionText('');
        setCaptionError(null);
      }
      return next;
    });
  }, []);

  const handleRefreshCommentsInLive = useCallback(async () => {
    if (!activeLiveSession?.sessionId || isRefreshingComments) return;
    setIsRefreshingComments(true);
    try {
      await pollCommentsForSession(activeLiveSession.sessionId);
    } finally {
      setIsRefreshingComments(false);
    }
  }, [activeLiveSession?.sessionId, isRefreshingComments, pollCommentsForSession]);

  const handleSendCommentInLive = useCallback(
    async (params: {message: string; platforms: PlatformId[]}): Promise<{error?: string}> => {
      if (!activeLiveSession?.sessionId) {
        return {error: 'Live session is not active.'};
      }
      try {
        const res = await postLiveComment(activeLiveSession.sessionId, params);
        if (res.commentsAdded.length > 0) {
          setLiveComments((prev) => {
            const map = new Map<string, LiveChatComment>();
            for (const item of prev) map.set(item.id, item);
            for (const item of res.commentsAdded) map.set(item.id, item);
            return Array.from(map.values())
              .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
              .slice(-200);
          });
        }
        const failures = Object.entries(res.sent)
          .filter(([, outcome]) => outcome && !outcome.ok && outcome.errorMessage)
          .map(([pid, outcome]) => `${pid}: ${outcome?.errorMessage}`);
        if (failures.length > 0 && res.commentsAdded.length === 0) {
          return {error: failures.join(' | ')};
        }
        if (failures.length > 0) {
          showToast(failures[0]);
        }
        return {};
      } catch (err) {
        return {
          error: err instanceof Error ? err.message : 'Unable to send live comment.',
        };
      }
    },
    [activeLiveSession?.sessionId, showToast]
  );

  const handleStopBroadcast = async (durationSeconds: number) => {
    const currentSessionId = activeLiveSession?.sessionId;
    const activeDualRecorder = dualRecorderRef.current;
    dualRecorderRef.current = null;
    setDualRecordingActive(false);
    setDualRecordingLabel(null);

    let dualSavePromise: Promise<void> | null = null;
    if (activeDualRecorder) {
      const liveTitle = studioConfig.title.trim() || 'Live Studio Session';
      const liveSessionIdHint = currentSessionId ?? `live_${Date.now()}`;
      const liveRatio = studioConfig.aspectRatio;
      const ownerUid = persisted.user.uid;
      dualSavePromise = activeDualRecorder
        .stopAndFinalize()
        .then(async (finalRes) => {
          if (!finalRes.ok) {
            setDualRecordingError(finalRes.errorMessage);
            showToast(finalRes.errorMessage);
            return;
          }
          const recId = `rec_16x9_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const saved = await saveFinalizedRecording({
            meta: {
              id: recId,
              userId: ownerUid,
              sessionId: liveSessionIdHint,
              title: liveTitle,
              createdAt: new Date().toISOString(),
              durationSeconds: Math.max(durationSeconds, finalRes.durationSeconds),
              fileSizeBytes: finalRes.blob.size,
              format: '16:9',
              resolutionLabel: finalRes.resolutionLabel,
              width: finalRes.width,
              height: finalRes.height,
              fps: finalRes.fps,
              mimeType: finalRes.mimeType,
              fileName: sanitizeDownloadFileName(liveTitle, finalRes.mimeType),
              status: 'saved',
              liveStreamAspectRatio: liveRatio,
              thumbnailDataUrl: finalRes.thumbnailDataUrl,
              errorMessage: null,
            },
            blob: finalRes.blob,
          });
          if (saved.ok) {
            setLatestDualSavedRecording(saved.item);
            showToast('Full 16:9 video saved automatically in Recordings');
          } else {
            setDualRecordingError(saved.errorMessage);
            showToast(saved.errorMessage);
          }
        })
        .catch((err) => {
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to save 16:9 recording.';
          setDualRecordingError(msg);
        });
    }

    if (dualSavePromise) {
      await dualSavePromise;
    }

    teardownLiveMediaTransport();

    let stoppedSummary: LiveSessionPublicSummary | null = null;
    if (currentSessionId) {
      stoppedSummary = await stopLiveSessionOnBackend(currentSessionId);
    }

    const now = new Date();
    const dateLabel = now.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
    const timeLabel = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });

    const activePlatforms = (['youtube', 'facebook', 'instagram'] as PlatformId[]).filter(
      (id) =>
        stoppedSummary
          ? stoppedSummary.destinations[id].selected
          : studioConfig.selectedPlatforms[id] &&
            persisted.platforms[id].status === 'connected'
    );

    const finalDuration = stoppedSummary?.durationSeconds ?? durationSeconds;
    const peakViewers = stoppedSummary?.totalConcurrentViewers ?? 0;
    const sessionId = stoppedSummary?.sessionId ?? `live_${Date.now()}`;
    const resolvedAspectRatio = stoppedSummary?.aspectRatio ?? studioConfig.aspectRatio;
    const savedThumbRef =
      activeLiveThumbnailMediaIdRef.current?.sessionId === sessionId
        ? activeLiveThumbnailMediaIdRef.current.mediaId
        : null;
    activeLiveThumbnailMediaIdRef.current = null;

    const newHistoryEntry: HistorySessionItem = {
      id: sessionId,
      title: stoppedSummary?.title || studioConfig.title || 'Live Studio Session',
      date: dateLabel,
      startTime: timeLabel,
      duration: formatDurationClock(finalDuration),
      platforms: activePlatforms,
      thumbnailUrl: '',
      thumbnailDeviceMediaId: savedThumbRef,
      aspectRatio: resolvedAspectRatio,
      description: stoppedSummary?.description ?? studioConfig.description,
      isSample: false,
      watchUrls: stoppedSummary
        ? {
            youtube: stoppedSummary.destinations.youtube.watchUrl ?? undefined,
            facebook: stoppedSummary.destinations.facebook.watchUrl ?? undefined,
            instagram: stoppedSummary.destinations.instagram.watchUrl ?? undefined,
          }
        : undefined,
      sampleStats: {
        views: peakViewers,
        likes: 0,
        comments: 0,
      },
      platformBreakdown: {
        youtube: {
          enabled: activePlatforms.includes('youtube'),
          statusLabel: stoppedSummary?.destinations.youtube.selected
            ? stoppedSummary.destinations.youtube.errorMessage
              ? `Failed · ${stoppedSummary.destinations.youtube.errorMessage}`
              : 'Ended'
            : 'Not Selected',
          sampleViews: stoppedSummary?.destinations.youtube.concurrentViewers ?? 0,
          watchUrl: stoppedSummary?.destinations.youtube.watchUrl ?? undefined,
        },
        facebook: {
          enabled: activePlatforms.includes('facebook'),
          statusLabel: stoppedSummary?.destinations.facebook.selected
            ? stoppedSummary.destinations.facebook.errorMessage
              ? `Failed · ${stoppedSummary.destinations.facebook.errorMessage}`
              : 'Ended'
            : 'Not Selected',
          sampleViews: stoppedSummary?.destinations.facebook.concurrentViewers ?? 0,
          watchUrl: stoppedSummary?.destinations.facebook.watchUrl ?? undefined,
        },
        instagram: {
          enabled: activePlatforms.includes('instagram'),
          statusLabel: stoppedSummary?.destinations.instagram.selected
            ? stoppedSummary.destinations.instagram.errorMessage || 'Ended'
            : 'Not Selected',
          sampleViews: stoppedSummary?.destinations.instagram.concurrentViewers ?? 0,
          watchUrl: stoppedSummary?.destinations.instagram.watchUrl ?? undefined,
        },
      },
    };

    const completedContext = {
      sessionId,
      title: newHistoryEntry.title,
      description: newHistoryEntry.description,
      durationSeconds: finalDuration,
      endedAt: now.toISOString(),
      aspectRatio: resolvedAspectRatio,
      selectedPlatforms: {
        youtube: activePlatforms.includes('youtube'),
        facebook: activePlatforms.includes('facebook'),
        instagram: activePlatforms.includes('instagram'),
      },
      sampleStats: newHistoryEntry.sampleStats,
    };

    setActiveLiveSession(null);
    setPersisted((prev) => ({
      ...prev,
      history: [newHistoryEntry, ...prev.history.filter((h) => h.id !== sessionId)],
      latestCompletedLive: completedContext,
    }));
    setScreenStack(['dashboard', 'live_completed']);
    showToast('Live broadcast ended and saved to history');
  };

  const handlePublishingJobSaved = useCallback((job: PublishingJobRecord) => {
    setPersisted((prev) => {
      const nextJobs = mergePublishingJobLists(prev.publishingJobs, [job]);
      return {
        ...prev,
        publishingJobs: nextJobs,
        contentLibrary: nextJobs.map(buildContentLibraryFromJob),
      };
    });
  }, []);

  const handleRefreshPublishingJobs = useCallback(async () => {
    const cloudJobs = await fetchUserPublishingJobsFromCloud(persisted.user.uid);
    if (!cloudJobs) return;
    setPersisted((prev) => {
      const nextJobs = mergeJobs(prev.publishingJobs, cloudJobs);
      return {
        ...prev,
        publishingJobs: nextJobs,
        contentLibrary: nextJobs.map(buildContentLibraryFromJob),
      };
    });
  }, [persisted.user.uid]);

  const handlePublishingJobsDeleted = useCallback((deletedJobIds: string[]) => {
    if (deletedJobIds.length === 0) return;
    const deletedSet = new Set(deletedJobIds);
    setPersisted((prev) => {
      const nextJobs = prev.publishingJobs.filter((job) => !deletedSet.has(job.jobId));
      return {
        ...prev,
        publishingJobs: nextJobs,
        contentLibrary: nextJobs.map(buildContentLibraryFromJob),
      };
    });
  }, []);

  const handleResumeDraft = (job: PublishingJobRecord) => {
    setDraftToResume(job);
    if (job.sourceType === 'short') {
      navigateTo('upload_shorts');
    } else {
      navigateTo('upload_video');
    }
    showToast('Loaded draft into editor');
  };

  const handleSaveSchedule = (item: ScheduledLiveItem, isEdit: boolean) => {
    setPersisted((prev) => ({
      ...prev,
      schedules: isEdit
        ? prev.schedules.map((s) => (s.id === item.id ? item : s))
        : [item, ...prev.schedules],
    }));
    showToast(isEdit ? 'Schedule updated' : 'Live broadcast scheduled');
  };

  const handleDeleteSchedule = (id: string) => {
    setPersisted((prev) => ({
      ...prev,
      schedules: prev.schedules.filter((s) => s.id !== id),
    }));
    showToast('Scheduled broadcast removed');
  };

  const handleLaunchScheduledInStudio = (item: ScheduledLiveItem) => {
    setStudioConfig((prev) => ({
      ...prev,
      title: item.title,
      description: item.description,
      selectedPlatforms: {
        youtube: item.platforms.includes('youtube'),
        facebook: item.platforms.includes('facebook'),
        instagram: item.platforms.includes('instagram'),
      },
    }));
    navigateTo('studio');
    showToast('Loaded scheduled stream into Live Studio');
  };

  const handleReuseHistoryInStudio = (session: HistorySessionItem) => {
    setStudioConfig((prev) => ({
      ...prev,
      title: session.title,
      description: session.description,
      aspectRatio: session.aspectRatio ?? prev.aspectRatio,
      selectedPlatforms: {
        youtube: session.platforms.includes('youtube'),
        facebook: session.platforms.includes('facebook'),
        instagram: session.platforms.includes('instagram'),
      },
    }));
    navigateTo('studio');
    showToast('Loaded previous setup into Live Studio');
  };

  const handleUpdateUser = (user: UserProfile) => {
    setPersisted((prev) => ({...prev, user}));
    if (
      isCustomerFirebaseSession(user.authProvider) &&
      isFirebaseConfigured() &&
      user.uid
    ) {
      void updateFirestoreUserProfile(user.uid, {
        displayName: user.name,
        email: user.email ?? user.contact,
        photoURL: user.avatarUrl ?? null,
      }).catch(() => {
        showToast('Saved locally; Firestore profile sync failed');
      });
    }
  };

  const handleUpdateSettings = (settings: AppSettingsState) => {
    setPersisted((prev) => ({...prev, settings}));
    setStudioConfig((prev) => ({
      ...prev,
      quality: settings.videoQuality,
      resolution: settings.resolution,
    }));
  };

  const handleSignOut = () => {
    teardownLiveMediaTransport();
    activeLiveThumbnailMediaIdRef.current = null;
    if (studioConfig.liveThumbnail?.previewObjectUrl) {
      URL.revokeObjectURL(studioConfig.liveThumbnail.previewObjectUrl);
    }
    setStudioConfig((prev) => ({
      ...prev,
      liveThumbnail: null,
    }));
    setActiveLiveSession(null);
    setFacebookPages([]);
    setConnectModalPlatform(null);
    setConnectAllModalOpen(false);
    setConnectAllSkipped([]);
    setDraftToResume(null);
    setLiveEligibility(null);
    recentOAuthReturnRef.current = null;
    lastOAuthErrorByPlatformRef.current = {};
    clearConnectAllSession();
    clearActivePrototypeSessionStorage();
    if (isCustomerFirebaseSession(persisted.user.authProvider) && isFirebaseConfigured()) {
      void signOutFirebase();
    }
    setPersisted(buildCleanCustomerDefaults(INITIAL_PROTOTYPE_STATE));
    setScreenStack(['auth']);
    showToast('Signed out successfully');
  };

  const activityAlerts: ShellActivityItem[] = [
    ...persisted.publishingJobs
      .filter(
        (job) =>
          job.overallStatus === 'failed' ||
          job.overallStatus === 'partial_failed'
      )
      .slice(0, 3)
      .map((job) => ({
        id: `alert-job-${job.jobId}`,
        title:
          job.youtubeContent.title ||
          job.facebookContent.title ||
          job.facebookContent.caption ||
          job.instagramContent.caption ||
          job.videoFileReference.fileName ||
          'Publishing Alert',
        detail:
          job.overallStatus === 'partial_failed'
            ? 'One or more platforms reported a publishing error.'
            : 'Publishing failed — open Content & History to review or retry.',
        severity: 'error' as const,
        targetScreen: 'content' as const,
      })),
    ...persisted.schedules.slice(0, 3).map((sched) => ({
      id: `alert-sched-${sched.id}`,
      title: sched.title,
      detail: `Scheduled: ${sched.date} · ${sched.time}`,
      severity: 'scheduled' as const,
      targetScreen: 'schedule' as const,
    })),
  ];

  if (currentScreen === 'splash') {
    return <SplashScreen onContinue={handleSplashContinue} />;
  }

  if (currentScreen === 'auth') {
    return (
      <>
        <AuthScreen
          onGoogleAuthenticated={handleGoogleAuthenticated}
          onEnterPrototypePreview={handleEnterPrototypePreview}
        />
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            className="fixed bottom-5 right-5 z-50 rounded-xl border border-[#FF6A00]/60 bg-[#0A162E] px-4 py-2.5 text-xs font-semibold text-white shadow-2xl"
          >
            {toastMessage}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <AppShell
        currentScreen={currentScreen}
        title={SCREEN_TITLES[currentScreen]}
        userName={persisted.user.name}
        userEmail={persisted.user.email}
        userAvatarUrl={persisted.user.avatarUrl}
        showBackButton={currentScreen !== 'dashboard'}
        hideBottomBar={currentScreen === 'broadcast'}
        activityAlerts={activityAlerts}
        onBack={handleBack}
        onNavigate={navigateTo}
      >
        {currentScreen === 'dashboard' && (
          <HomeDashboardScreen
            user={persisted.user}
            platforms={persisted.platforms}
            upcomingCount={persisted.schedules.length}
            schedules={persisted.schedules}
            history={persisted.history}
            publishingJobs={persisted.publishingJobs}
            latestCompletedLive={persisted.latestCompletedLive}
            isRefreshingConnections={isRefreshingConnections}
            onRefreshConnections={() => void handleRefreshPlatformConnections()}
            onOpenConnectFlow={handleOpenConnectModal}
            onOpenConnectAll={handleOpenConnectAll}
            onDisconnectPlatform={handleDisconnectPlatform}
            onDeleteSchedule={handleDeleteSchedule}
            onLaunchScheduledInStudio={handleLaunchScheduledInStudio}
            onNavigate={navigateTo}
          />
        )}

        {currentScreen === 'studio' && (
          <LiveStudioScreen
            config={studioConfig}
            platforms={persisted.platforms}
            mediaStream={liveMediaStream}
            cameraError={liveCameraError}
            isAcquiringCamera={isAcquiringCamera}
            eligibility={liveEligibility}
            isCheckingEligibility={isCheckingEligibility}
            isGoogleSignedIn={isCustomerFirebaseSession(persisted.user.authProvider)}
            onRetryCamera={() => void acquireStudioCamera()}
            onRefreshEligibility={() => void refreshLiveEligibility(true)}
            onUpdateConfig={setStudioConfig}
            onOpenConnectFlow={handleOpenConnectModal}
            onStartLiveConfirmed={handleStartLiveConfirmed}
          />
        )}

        {currentScreen === 'broadcast' && (
          <ActiveBroadcastScreen
            config={studioConfig}
            platforms={persisted.platforms}
            mediaStream={liveMediaStream}
            liveSession={activeLiveSession}
            wsState={liveWsState}
            wsChunksSent={liveWsChunksSent}
            wsErrorMessage={liveWsErrorMessage}
            isFlippingCamera={isFlippingCamera}
            overlayEnabled={overlayEnabled}
            overlayText={overlayText}
            captionEnabled={captionEnabled}
            captionLanguage={captionLanguage}
            captionTextSize={captionTextSize}
            captionStyle={captionStyle}
            captionText={liveCaptionText}
            captionStatus={captionStatus}
            captionError={captionError}
            liveComments={liveComments}
            chatAvailability={liveChatAvailability}
            isRefreshingComments={isRefreshingComments}
            dualRecordingActive={dualRecordingActive}
            dualRecordingLabel={dualRecordingLabel}
            dualRecordingError={dualRecordingError}
            onFlipCamera={() => void handleFlipCameraInLive()}
            onToggleCamera={handleToggleCameraInLive}
            onToggleMic={handleToggleMicInLive}
            onToggleOverlay={handleToggleOverlayInLive}
            onChangeOverlayText={setOverlayText}
            onToggleCaption={handleToggleCaptionInLive}
            onChangeCaptionLanguage={setCaptionLanguage}
            onChangeCaptionTextSize={setCaptionTextSize}
            onChangeCaptionStyle={setCaptionStyle}
            onRefreshComments={() => void handleRefreshCommentsInLive()}
            onSendComment={handleSendCommentInLive}
            onStopConfirmed={handleStopBroadcast}
          />
        )}

        {currentScreen === 'live_completed' && persisted.latestCompletedLive && (
          <LiveCompletedScreen
            userId={persisted.user.uid}
            context={persisted.latestCompletedLive}
            platforms={persisted.platforms}
            savedDualRecording={latestDualSavedRecording}
            onOpenConnectFlow={handleOpenConnectModal}
            onJobSaved={handlePublishingJobSaved}
            onSaveForLaterAndExit={() => setScreenStack(['dashboard', 'content'])}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'live_completed' && !persisted.latestCompletedLive && (
          <PublishingHistoryScreen
            jobs={persisted.publishingJobs}
            liveHistory={persisted.history}
            platforms={persisted.platforms}
            onJobUpdated={handlePublishingJobSaved}
            onJobsDeleted={handlePublishingJobsDeleted}
            onRefreshJobs={handleRefreshPublishingJobs}
            onResumeDraft={handleResumeDraft}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'upload_video' && (
          <VideoUploadScreen
            key={draftToResume?.jobId ?? 'new_video'}
            userId={persisted.user.uid}
            platforms={persisted.platforms}
            initialDraft={draftToResume}
            publishingJobs={persisted.publishingJobs}
            onRefreshJobs={handleRefreshPublishingJobs}
            onOpenConnectFlow={handleOpenConnectModal}
            onJobSaved={handlePublishingJobSaved}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'upload_shorts' && (
          <ShortsUploadScreen
            key={draftToResume?.jobId ?? 'new_short'}
            userId={persisted.user.uid}
            platforms={persisted.platforms}
            initialDraft={draftToResume}
            publishingJobs={persisted.publishingJobs}
            onRefreshJobs={handleRefreshPublishingJobs}
            onOpenConnectFlow={handleOpenConnectModal}
            onJobSaved={handlePublishingJobSaved}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'content' && (
          <PublishingHistoryScreen
            jobs={persisted.publishingJobs}
            liveHistory={persisted.history}
            platforms={persisted.platforms}
            onJobUpdated={handlePublishingJobSaved}
            onJobsDeleted={handlePublishingJobsDeleted}
            onRefreshJobs={handleRefreshPublishingJobs}
            onResumeDraft={handleResumeDraft}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'recordings' && (
          <RecordingsScreen
            userId={persisted.user.uid}
            dualFormatEnabled={Boolean(studioConfig.dualFormatRecording?.enabled)}
            liveHistory={persisted.history}
            onNavigate={navigateTo}
            onNotify={showToast}
          />
        )}

        {currentScreen === 'schedule' && (
          <LiveScheduleScreen
            schedules={persisted.schedules}
            onSaveSchedule={handleSaveSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onLaunchInStudio={handleLaunchScheduledInStudio}
          />
        )}

        {currentScreen === 'history' && (
          <LiveHistoryScreen
            sessions={persisted.history}
            isRealCloudHistory={isCustomerFirebaseSession(persisted.user.authProvider)}
            onReuseInStudio={handleReuseHistoryInStudio}
            onOpenStudio={() => navigateTo('studio')}
          />
        )}

        {currentScreen === 'analytics' && (
          <AnalyticsScreen
            platforms={persisted.platforms}
            publishingJobs={persisted.publishingJobs}
            liveHistory={persisted.history}
            schedules={persisted.schedules}
            onNavigate={navigateTo}
          />
        )}

        {currentScreen === 'connections' && (
          <PlatformConnectionsScreen
            platforms={persisted.platforms}
            isRefreshingConnections={isRefreshingConnections}
            onRefreshConnections={() => void handleRefreshPlatformConnections()}
            onOpenConnectFlow={handleOpenConnectModal}
            onOpenConnectAll={handleOpenConnectAll}
            onDisconnectPlatform={handleDisconnectPlatform}
          />
        )}

        {currentScreen === 'settings' && (
          <SettingsScreen
            user={persisted.user}
            platforms={persisted.platforms}
            settings={persisted.settings}
            isRefreshingConnections={isRefreshingConnections}
            onRefreshConnections={() => void handleRefreshPlatformConnections()}
            onUpdateUser={handleUpdateUser}
            onUpdateSettings={handleUpdateSettings}
            onOpenConnectFlow={handleOpenConnectModal}
            onOpenConnectAll={handleOpenConnectAll}
            onDisconnectPlatform={handleDisconnectPlatform}
            onReplaySplash={() => setScreenStack(['splash'])}
            onSignOut={handleSignOut}
            onNotify={showToast}
          />
        )}
      </AppShell>

      <PlatformConnectModal
        key={connectModalPlatform?.id ?? 'closed'}
        platform={connectModalPlatform}
        onClose={() => setConnectModalPlatform(null)}
        onConfirmConnect={handleConfirmConnect}
        onStartInstagramOAuth={handleStartInstagramOAuth}
        onStartYouTubeOAuth={handleStartYouTubeOAuth}
        onStartFacebookOAuth={handleStartFacebookOAuth}
        facebookPages={facebookPages}
        isLoadingFacebookPages={isLoadingFacebookPages}
        onSelectFacebookPage={handleSelectFacebookPage}
        onVerifyFacebookPermissions={handleVerifyFacebookPermissions}
        isVerifyingFacebookPermissions={isVerifyingFacebookPermissions}
        backendCapabilities={backendCapabilities}
        isLoadingBackendCapabilities={isLoadingBackendCapabilities}
      />

      <ConnectAllPlatformsModal
        open={connectAllModalOpen}
        userId={persisted.user.uid}
        platforms={persisted.platforms}
        facebookPages={facebookPages}
        skippedPlatforms={connectAllSkipped}
        onSkipPlatform={handleSkipConnectAllPlatform}
        onStartOAuth={handleStartOAuthFromConnectAll}
        onSelectFacebookPage={handleSelectFacebookPage}
        onClose={handleCloseConnectAll}
      />

      <OfflineIndicator />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-16 right-4 z-50 rounded-xl border border-[#FF6A00]/60 bg-[#0A162E] px-4 py-2.5 text-xs font-semibold text-white shadow-2xl lg:bottom-5 lg:right-6"
        >
          {toastMessage}
        </div>
      )}
    </>
  );
}
