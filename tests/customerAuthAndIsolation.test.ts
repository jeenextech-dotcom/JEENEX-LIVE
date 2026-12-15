import assert from 'node:assert/strict';
import test from 'node:test';
import {INITIAL_PROTOTYPE_STATE} from '../src/data/seedData.ts';
import {
  getNextPlatformToConnect,
  getPendingConnectPlatforms,
  isConnectAllFlowComplete,
} from '../src/services/connectAllFlow.ts';
import {reconcilePlatformAccountAfterSync} from '../src/services/platformConnectionSync.ts';
import {
  buildCleanCustomerDefaults,
  clearActivePrototypeSessionStorage,
  getScopedStorageKey,
  loadPrototypeState,
  savePrototypeState,
} from '../src/services/prototypeStorage.ts';
import type {PlatformAccount, PlatformId} from '../src/types/app.ts';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

function installMockWindowStorage(storage: Storage): () => void {
  const prevWindow = (globalThis as {window?: unknown}).window;
  (globalThis as {window: unknown}).window = {localStorage: storage};
  return () => {
    if (prevWindow === undefined) {
      delete (globalThis as {window?: unknown}).window;
    } else {
      (globalThis as {window: unknown}).window = prevWindow;
    }
  };
}

test('loadPrototypeState strictly isolates customers and never leaks legacy or sample data', () => {
  const storage = createMemoryStorage();
  const restoreWindow = installMockWindowStorage(storage);

  try {
    // Seed legacy unscoped state that must NEVER leak into authenticated customers
    storage.setItem(
      'jeenex_live_v1_state',
      JSON.stringify({
        isAuthenticated: true,
        user: {
          ...INITIAL_PROTOTYPE_STATE.user,
          uid: 'legacy_user',
          name: 'Legacy Sample Creator',
        },
        schedules: INITIAL_PROTOTYPE_STATE.schedules,
        history: INITIAL_PROTOTYPE_STATE.history,
      })
    );

    // New Customer A signs up -> clean empty records, zero sample schedules/history
    const customerAInitial = loadPrototypeState(
      INITIAL_PROTOTYPE_STATE,
      'customer_uid_alpha'
    );
    assert.equal(customerAInitial.schedules.length, 0);
    assert.equal(customerAInitial.history.length, 0);
    assert.equal(customerAInitial.publishingJobs.length, 0);
    assert.equal(customerAInitial.platforms.youtube.status, 'disconnected');
    assert.equal(customerAInitial.platforms.facebook.status, 'disconnected');
    assert.equal(customerAInitial.platforms.instagram.status, 'disconnected');

    // Save Customer A's connected YouTube & schedule
    savePrototypeState({
      ...customerAInitial,
      isAuthenticated: true,
      user: {
        ...customerAInitial.user,
        uid: 'customer_uid_alpha',
        name: 'Alpha Studio',
        email: 'alpha@example.com',
        authProvider: 'email',
      },
      platforms: {
        ...customerAInitial.platforms,
        youtube: {
          ...customerAInitial.platforms.youtube,
          status: 'connected',
          accountId: 'UC_ALPHA',
          accountHandle: '@AlphaStudio',
        },
      },
      schedules: [
        {
          id: 'alpha_sch_1',
          date: '2026-12-20',
          time: '18:00',
          title: 'Alpha Private Schedule',
          description: 'Customer A stream',
          platforms: ['youtube'],
        },
      ],
    });

    // Customer B signs in -> must have completely empty state with zero Customer A data
    const customerBInitial = loadPrototypeState(
      INITIAL_PROTOTYPE_STATE,
      'customer_uid_beta'
    );
    assert.equal(customerBInitial.user.uid, 'customer_uid_beta');
    assert.equal(customerBInitial.platforms.youtube.status, 'disconnected');
    assert.equal(customerBInitial.platforms.youtube.accountId, null);
    assert.equal(customerBInitial.schedules.length, 0);
    assert.equal(customerBInitial.history.length, 0);

    // Customer A's scoped record remains intact under Customer A's UID key
    const reloadedA = loadPrototypeState(
      INITIAL_PROTOTYPE_STATE,
      'customer_uid_alpha'
    );
    assert.equal(reloadedA.platforms.youtube.accountHandle, '@AlphaStudio');
    assert.equal(reloadedA.schedules[0]?.id, 'alpha_sch_1');
    assert.ok(storage.getItem(getScopedStorageKey('customer_uid_alpha')));

    // Sign-out clears active_uid pointer and resets memory defaults cleanly
    clearActivePrototypeSessionStorage();
    assert.equal(storage.getItem('jeenex_live_v1_active_uid'), null);

    const signedOutDefaults = buildCleanCustomerDefaults(INITIAL_PROTOTYPE_STATE);
    assert.equal(signedOutDefaults.isAuthenticated, false);
    assert.equal(signedOutDefaults.schedules.length, 0);
    assert.equal(signedOutDefaults.history.length, 0);
    assert.equal(signedOutDefaults.platforms.facebook.status, 'disconnected');
  } finally {
    restoreWindow();
  }
});

test('reconcilePlatformAccountAfterSync surfaces expired/revoked state cleanly and clears it on reconnect', () => {
  const baseFb: PlatformAccount = {
    id: 'facebook',
    name: 'Facebook',
    status: 'disconnected',
    accountHandle: 'Not Connected',
    accountId: null,
    profilePictureUrl: null,
  };

  const expiredAccount = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: baseFb,
    backendConnections: [
      {
        platform: 'facebook',
        accountId: 'page_vajan',
        accountName: 'vajan.fit',
        connectionStatus: 'expired',
        apiConfigured: true,
        requiredScopes: ['pages_show_list', 'pages_manage_posts'],
        note: 'Facebook OAuth session expired. Reconnect your Facebook Page.',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(expiredAccount.status, 'disconnected');
  assert.equal(expiredAccount.connectionState, 'expired');
  assert.equal(expiredAccount.isExpired, true);
  assert.equal(expiredAccount.accountHandle, 'Not Connected');

  const reconnectedAccount = reconcilePlatformAccountAfterSync({
    platformId: 'facebook',
    fallbackAccount: expiredAccount,
    backendConnections: [
      {
        platform: 'facebook',
        accountId: 'page_vajan',
        accountName: 'vajan.fit',
        connectionStatus: 'connected',
        apiConfigured: true,
        requiredScopes: ['pages_show_list', 'pages_manage_posts'],
        grantedScopes: ['pages_show_list', 'pages_manage_posts'],
        note: 'Facebook Page connected (vajan.fit).',
      },
    ],
    backendFetchError: null,
    recentOAuthReturn: null,
  });

  assert.equal(reconnectedAccount.status, 'connected');
  assert.equal(reconnectedAccount.connectionState, 'connected');
  assert.equal(reconnectedAccount.isExpired, false);
  assert.equal(reconnectedAccount.accountHandle, 'vajan.fit');
});

test('connectAllFlow skips already connected and user-skipped platforms cleanly', () => {
  const platforms: Record<PlatformId, PlatformAccount> = {
    youtube: {
      id: 'youtube',
      name: 'YouTube',
      status: 'connected',
      accountHandle: '@JeenexChannel',
      accountId: 'UC_123',
    },
    facebook: {
      id: 'facebook',
      name: 'Facebook',
      status: 'disconnected',
      accountHandle: 'Not Connected',
      accountId: null,
    },
    instagram: {
      id: 'instagram',
      name: 'Instagram',
      status: 'disconnected',
      accountHandle: 'Not Connected',
      accountId: null,
    },
  };

  assert.deepEqual(getPendingConnectPlatforms(platforms, []), [
    'facebook',
    'instagram',
  ]);
  assert.equal(getNextPlatformToConnect(platforms, []), 'facebook');
  assert.equal(isConnectAllFlowComplete(platforms, []), false);

  // Skip Facebook -> Instagram becomes next
  assert.equal(getNextPlatformToConnect(platforms, ['facebook']), 'instagram');
  assert.equal(isConnectAllFlowComplete(platforms, ['facebook']), false);

  // Connect Instagram while Facebook is skipped -> flow complete
  const withIgConnected: Record<PlatformId, PlatformAccount> = {
    ...platforms,
    instagram: {
      ...platforms.instagram,
      status: 'connected',
      accountHandle: '@jeenex_ig',
      accountId: 'ig_999',
    },
  };
  assert.equal(getNextPlatformToConnect(withIgConnected, ['facebook']), null);
  assert.equal(isConnectAllFlowComplete(withIgConnected, ['facebook']), true);
});
