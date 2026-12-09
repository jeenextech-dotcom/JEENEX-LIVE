import type {PlanCapabilities, PlanTier} from '../types/publishing.js';

export const PLAN_CATALOG: Record<PlanTier, PlanCapabilities> = {
  free_personal: {
    tier: 'free_personal',
    label: 'Free Personal Plan',
    multiPlatformLive: true,
    videoPublishing: true,
    shortsReelsPublishing: true,
    maxPlatformsPerJob: 3,
    scheduledPublishing: true,
    teamSeats: 1,
  },
  creator: {
    tier: 'creator',
    label: 'Creator Plan',
    multiPlatformLive: true,
    videoPublishing: true,
    shortsReelsPublishing: true,
    maxPlatformsPerJob: 3,
    scheduledPublishing: true,
    teamSeats: 3,
  },
  professional: {
    tier: 'professional',
    label: 'Professional Plan',
    multiPlatformLive: true,
    videoPublishing: true,
    shortsReelsPublishing: true,
    maxPlatformsPerJob: 3,
    scheduledPublishing: true,
    teamSeats: 10,
  },
};

export function getPlanCapabilities(tier: PlanTier = 'free_personal'): PlanCapabilities {
  return PLAN_CATALOG[tier] ?? PLAN_CATALOG.free_personal;
}
