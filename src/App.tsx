import {useCallback, useEffect, useState} from 'react';
import {AppShell} from './components/AppShell';
import {PlatformConnectModal} from './components/PlatformConnectModal';
import {
  DEFAULT_STUDIO_CONFIG,
  INITIAL_PROTOTYPE_STATE,
} from './data/seedData';
import {ActiveBroadcastScreen} from './screens/ActiveBroadcastScreen';
import {AuthScreen} from './screens/AuthScreen';
import {HomeDashboardScreen} from './screens/HomeDashboardScreen';
import {LiveHistoryScreen} from './screens/LiveHistoryScreen';
import {LiveScheduleScreen} from './screens/LiveScheduleScreen';
import {LiveStudioScreen} from './screens/LiveStudioScreen';
import {SettingsScreen} from './screens/SettingsScreen';
import {SplashScreen} from './screens/SplashScreen';
import {
  isFirebaseConfigured,
  testFirestoreConnection,
} from './services/firebaseClient';
import {
  syncUserProfileOnLogin,
  updateFirestoreUserProfile,
} from './services/firestoreUserService';
import {
  createScopedUserId,
  signOutFirebase,
  subscribeToFirebaseAuthState,
} from './services/googleAuthService';
import {
  loadPrototypeState,
  PrototypePersistedState,
  savePrototypeState,
} from './services/prototypeStorage';
import {
  AppScreen,
  AppSettingsState,
  GoogleIdentityProfile,
  HistorySessionItem,
  PlatformAccount,
  PlatformId,
  ScheduledLiveItem,
  StudioConfig,
  UserProfile,
} from './types/app';

const SCREEN_TITLES: Record<AppScreen, string> = {
  splash: 'JEENEX LIVE',
  auth: 'Sign In',
  dashboard: 'Home Dashboard',
  studio: 'Live Studio',
  broadcast: 'Live Broadcast',
  schedule: 'Live Schedule',
  history: 'Live History',
  settings: 'Settings',
};

function formatDurationClock(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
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
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const currentScreen = screenStack[screenStack.length - 1] ?? 'splash';

  useEffect(() => {
    savePrototypeState(persisted);
  }, [persisted]);

  useEffect(() => {
    if (!isFirebaseConfigured()) return;
    void testFirestoreConnection();

    const unsubscribe = subscribeToFirebaseAuthState((firebaseUser) => {
      if (!firebaseUser) {
        setPersisted((prev) =>
          prev.user.authProvider === 'google' && prev.isAuthenticated
            ? {...prev, isAuthenticated: false}
            : prev
        );
        return;
      }

      void syncUserProfileOnLogin(firebaseUser)
        .then(({profile}) => {
          const scopedUid = createScopedUserId(profile.uid);
          const existingOrDefault = loadPrototypeState(
            INITIAL_PROTOTYPE_STATE,
            scopedUid
          );
          setPersisted({
            ...existingOrDefault,
            isAuthenticated: true,
            user: {
              ...existingOrDefault.user,
              uid: scopedUid,
              name: profile.displayName,
              contact: profile.email || existingOrDefault.user.contact,
              email: profile.email,
              avatarUrl: profile.photoURL ?? undefined,
              authProvider: 'google',
            },
          });
          setScreenStack((prev) =>
            prev.length === 1 && (prev[0] === 'auth' || prev[0] === 'splash')
              ? [existingOrDefault.settings.defaultStartScreen]
              : prev
          );
        })
        .catch(() => {
          // Keep existing state safely if Firestore sync fails offline
        });
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const navigateTo = useCallback((nextScreen: AppScreen) => {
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
    const scopedUid = createScopedUserId(identity.googleSub);
    const existingOrDefault = loadPrototypeState(INITIAL_PROTOTYPE_STATE, scopedUid);
    setPersisted({
      ...existingOrDefault,
      isAuthenticated: true,
      user: {
        ...existingOrDefault.user,
        uid: scopedUid,
        name: identity.name,
        contact: identity.email,
        email: identity.email,
        avatarUrl: identity.avatarUrl,
        authProvider: 'google',
      },
    });
    setScreenStack([existingOrDefault.settings.defaultStartScreen]);
    showToast(
      isNewUser
        ? `JEENEX LIVE profile created for ${identity.name}`
        : `Signed in with Google as ${identity.name}`
    );
  };

  const handleEnterPrototypePreview = () => {
    setScreenStack([persisted.settings.defaultStartScreen]);
    showToast('Opened UI prototype preview (Google OAuth not configured)');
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
    showToast(`${persisted.platforms[platformId].name} connected (${accountHandle})`);
  };

  const handleDisconnectPlatform = (platformId: PlatformId) => {
    setPersisted((prev) => ({
      ...prev,
      platforms: {
        ...prev.platforms,
        [platformId]: {
          ...prev.platforms[platformId],
          status: 'disconnected',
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

  const handleStopBroadcast = (
    durationSeconds: number,
    finalStats: {views: number; likes: number; comments: number}
  ) => {
    const activePlatforms = (['youtube', 'facebook', 'instagram'] as PlatformId[]).filter(
      (id) =>
        studioConfig.selectedPlatforms[id] &&
        persisted.platforms[id].status === 'connected'
    );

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

    const newHistoryEntry: HistorySessionItem = {
      id: `hist-${Date.now()}`,
      title: studioConfig.title || 'Prototype Live Session',
      date: dateLabel,
      startTime: timeLabel,
      duration: formatDurationClock(durationSeconds),
      platforms: activePlatforms.length > 0 ? activePlatforms : ['youtube'],
      thumbnailUrl: '/src/assets/images/broadcast_talk_desk_1796795143829.jpg',
      description: `${studioConfig.description} (Prototype simulation logged locally)`,
      sampleStats: finalStats,
      platformBreakdown: {
        youtube: {
          enabled: activePlatforms.includes('youtube'),
          statusLabel: activePlatforms.includes('youtube') ? 'Completed' : 'Not Selected',
          sampleViews: activePlatforms.includes('youtube')
            ? Math.round(finalStats.views * 0.5)
            : 0,
        },
        facebook: {
          enabled: activePlatforms.includes('facebook'),
          statusLabel: activePlatforms.includes('facebook') ? 'Completed' : 'Not Selected',
          sampleViews: activePlatforms.includes('facebook')
            ? Math.round(finalStats.views * 0.3)
            : 0,
        },
        instagram: {
          enabled: activePlatforms.includes('instagram'),
          statusLabel: activePlatforms.includes('instagram') ? 'Completed' : 'Not Selected',
          sampleViews: activePlatforms.includes('instagram')
            ? Math.round(finalStats.views * 0.2)
            : 0,
        },
      },
    };

    setPersisted((prev) => ({
      ...prev,
      history: [newHistoryEntry, ...prev.history],
    }));
    setScreenStack(['dashboard', 'history']);
    showToast('Prototype broadcast ended and saved to Live History');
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
    if (user.authProvider === 'google' && isFirebaseConfigured() && user.uid) {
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
    if (persisted.user.authProvider === 'google' && isFirebaseConfigured()) {
      void signOutFirebase();
    }
    setPersisted((prev) => ({...prev, isAuthenticated: false}));
    setScreenStack(['auth']);
    showToast('Signed out successfully');
  };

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
            className="fixed bottom-5 right-5 z-50 rounded-xl bg-[#0A1E4D] px-4 py-2.5 text-xs font-semibold text-white shadow-lg"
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
        showBackButton={currentScreen !== 'dashboard'}
        hideBottomBar={currentScreen === 'broadcast'}
        onBack={handleBack}
        onNavigate={navigateTo}
      >
        {currentScreen === 'dashboard' && (
          <HomeDashboardScreen
            user={persisted.user}
            platforms={persisted.platforms}
            upcomingCount={persisted.schedules.length}
            historyCount={persisted.history.length}
            onOpenConnectFlow={setConnectModalPlatform}
            onDisconnectPlatform={handleDisconnectPlatform}
            onNavigate={navigateTo}
          />
        )}

        {currentScreen === 'studio' && (
          <LiveStudioScreen
            config={studioConfig}
            platforms={persisted.platforms}
            onUpdateConfig={setStudioConfig}
            onOpenConnectFlow={setConnectModalPlatform}
            onStartLiveConfirmed={() => navigateTo('broadcast')}
          />
        )}

        {currentScreen === 'broadcast' && (
          <ActiveBroadcastScreen
            config={studioConfig}
            platforms={persisted.platforms}
            onStopConfirmed={handleStopBroadcast}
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
            onReuseInStudio={handleReuseHistoryInStudio}
          />
        )}

        {currentScreen === 'settings' && (
          <SettingsScreen
            user={persisted.user}
            platforms={persisted.platforms}
            settings={persisted.settings}
            onUpdateUser={handleUpdateUser}
            onUpdateSettings={handleUpdateSettings}
            onOpenConnectFlow={setConnectModalPlatform}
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
      />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-16 right-4 z-50 rounded-xl bg-[#0A1E4D] px-4 py-2.5 text-xs font-semibold text-white shadow-lg lg:bottom-5 lg:right-6"
        >
          {toastMessage}
        </div>
      )}
    </>
  );
}
