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

  if (active.every((s) => s === 'draft')) {
    return 'draft';
  }

  if (active.some((s) => s === 'uploading' || s === 'processing')) {
    return 'publishing';
  }

  if (active.every((s) => s === 'waiting')) {
    return 'waiting';
  }

  if (active.every((s) => s === 'published')) {
    return 'published';
  }

  const hasPublished = active.some((s) => s === 'published');
  const hasFailed = active.some((s) => s === 'failed');
  const hasIntegrationPending = active.some((s) => s === 'integration_pending');

  if (hasPublished && (hasFailed || hasIntegrationPending)) {
    return 'partial_failed';
  }

  if (hasFailed) {
    return hasIntegrationPending ? 'partial_failed' : 'failed';
  }

  if (hasIntegrationPending) {
    return 'integration_pending';
  }

  return 'waiting';
}
