import type {PlatformAccount, PlatformId} from '../types/app';
import type {PublishingJobRecord} from '../types/publishing';
import {
  retryPublishingJobViaBackendOrHonestLocal,
  submitPublishingJobToBackendOrHonestLocal,
  type SubmitPublishingJobParams,
} from './publishingApiService';

export async function publishToSelectedPlatforms(
  params: SubmitPublishingJobParams
): Promise<PublishingJobRecord> {
  return submitPublishingJobToBackendOrHonestLocal(params);
}

export async function retryFailedPlatformsOnJob(
  job: PublishingJobRecord,
  targetPlatforms: PlatformId[],
  platforms: Record<PlatformId, PlatformAccount>
): Promise<PublishingJobRecord> {
  return retryPublishingJobViaBackendOrHonestLocal(job, targetPlatforms, platforms);
}
