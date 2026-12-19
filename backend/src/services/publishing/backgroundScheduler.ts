import {logger} from '../../utils/logger.js';
import {cleanupUnusedOrDueMedia} from '../media/ephemeralMediaRelayService.js';
import {
  runInstagramScheduledPublishTick,
  type ScheduledTickSummary,
} from './scheduledPublishingWorker.js';

export interface InstagramBackgroundSchedulerOptions {
  intervalMs?: number;
  runOnStart?: boolean;
  runTick?: () => Promise<ScheduledTickSummary>;
  onError?: (error: unknown) => void;
}

export interface InstagramBackgroundSchedulerHandle {
  stop: () => void;
  stopAndDrain: (timeoutMs?: number) => Promise<void>;
  triggerNow: () => Promise<void>;
  isRunning: () => boolean;
  getLastTickAtMs: () => number | null;
}

const DEFAULT_SCHEDULER_INTERVAL_MS = 30_000;
const DEFAULT_WAKE_THROTTLE_MS = 20_000;

let sharedSchedulerHandle: InstagramBackgroundSchedulerHandle | null = null;
let lastWakeAttemptMs = 0;

export function registerSharedBackgroundScheduler(
  handle: InstagramBackgroundSchedulerHandle | null
): void {
  sharedSchedulerHandle = handle;
}

export function triggerInstagramSchedulerWakeCatchUp(
  reason: string,
  throttleMs = DEFAULT_WAKE_THROTTLE_MS
): boolean {
  if (!sharedSchedulerHandle) {
    return false;
  }

  const nowMs = Date.now();
  const lastRunMs = Math.max(
    lastWakeAttemptMs,
    sharedSchedulerHandle.getLastTickAtMs() ?? 0
  );
  if (sharedSchedulerHandle.isRunning() || nowMs - lastRunMs < throttleMs) {
    return false;
  }

  lastWakeAttemptMs = nowMs;
  logger.debug('Triggering Instagram scheduler wake catch-up', {reason});
  void sharedSchedulerHandle.triggerNow();
  return true;
}

export function resetSharedSchedulerForTests(): void {
  sharedSchedulerHandle = null;
  lastWakeAttemptMs = 0;
}

export function startInstagramBackgroundScheduler(
  options: InstagramBackgroundSchedulerOptions = {}
): InstagramBackgroundSchedulerHandle {
  const intervalMs = Math.max(50, options.intervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS);
  const runTick =
    options.runTick ?? (() => runInstagramScheduledPublishTick({limit: 20}));

  let stopped = false;
  let inFlightPromise: Promise<void> | null = null;
  let lastLoggedErrorMessage: string | null = null;
  let lastTickAtMs: number | null = null;

  const executeTick = async (): Promise<void> => {
    if (stopped || inFlightPromise) {
      return;
    }

    const current = (async () => {
      try {
        lastTickAtMs = Date.now();
        const result = await runTick();
        await cleanupUnusedOrDueMedia().catch(() => 0);
        lastLoggedErrorMessage = null;
        if (
          result.scanned > 0 ||
          result.published > 0 ||
          result.failed > 0 ||
          result.retried > 0 ||
          result.integrationPending > 0
        ) {
          logger.info('Background Instagram scheduler tick processed jobs', {
            scanned: result.scanned,
            published: result.published,
            retried: result.retried,
            failed: result.failed,
            integrationPending: result.integrationPending,
            skippedLocked: result.skippedLocked,
          });
        }
      } catch (error) {
        options.onError?.(error);
        const msg =
          error instanceof Error ? error.message : 'Unknown background scheduler error';
        if (msg !== lastLoggedErrorMessage) {
          lastLoggedErrorMessage = msg;
          logger.warn('Background Instagram scheduler tick skipped or failed', {
            error: msg,
          });
        }
      } finally {
        inFlightPromise = null;
      }
    })();

    inFlightPromise = current;
    await current;
  };

  const timer = setInterval(() => {
    void executeTick();
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  logger.info('Instagram background scheduler started', {
    intervalMs,
  });

  if (options.runOnStart !== false) {
    void executeTick();
  }

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (sharedSchedulerHandle === handle) {
      sharedSchedulerHandle = null;
    }
    logger.info('Instagram background scheduler stopped');
  };

  const handle: InstagramBackgroundSchedulerHandle = {
    stop,
    stopAndDrain: async (timeoutMs = 5_000) => {
      stop();
      if (!inFlightPromise) return;
      await Promise.race([
        inFlightPromise.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    },
    triggerNow: async () => {
      await executeTick();
    },
    isRunning: () => Boolean(inFlightPromise),
    getLastTickAtMs: () => lastTickAtMs,
  };

  return handle;
}
