import type {
  JobOverallStatus,
  PlatformId,
  PlatformPublishStatus,
} from '../../types/publishing.js';

export const ALL_PLATFORMS: PlatformId[] = ['youtube', 'facebook', 'instagram'];

export function computeOverallJobStatus(
  platformStatuses: Record<PlatformId, PlatformPublishStatus>
): JobOverallStatus {
  const active = ALL_PLATFORMS.map((p) => platformStatuses[p]).filter(
    (status) => status !== 'not_selected'
  );

  if (active.length === 0) {
    return 'draft';
  }

  const nonCancelled = active.filter((s) => s !== 'cancelled');
  if (nonCancelled.length === 0) {
    return 'cancelled';
  }

  if (nonCancelled.every((s) => s === 'draft')) {
    return 'draft';
  }

  if (nonCancelled.some((s) => s === 'uploading' || s === 'processing')) {
    return 'publishing';
  }

  const hasPublished = nonCancelled.some((s) => s === 'published');
  const hasScheduled = nonCancelled.some((s) => s === 'scheduled');
  const hasReminderPending = nonCancelled.some((s) => s === 'reminder_pending');
  const hasFailed = nonCancelled.some((s) => s === 'failed');
  const hasIntegrationPending = nonCancelled.some((s) => s === 'integration_pending');

  if (
    hasFailed &&
    (hasPublished || hasScheduled || hasReminderPending || hasIntegrationPending)
  ) {
    return 'partial_failed';
  }

  if (hasFailed) {
    return 'failed';
  }

  if (hasIntegrationPending && (hasPublished || hasScheduled || hasReminderPending)) {
    return 'partial_failed';
  }

  if (hasIntegrationPending) {
    return 'integration_pending';
  }

  if (hasScheduled) {
    return 'scheduled';
  }

  if (hasReminderPending) {
    return 'reminder_pending';
  }

  if (nonCancelled.every((s) => s === 'published')) {
    return 'published';
  }

  return 'waiting';
}
