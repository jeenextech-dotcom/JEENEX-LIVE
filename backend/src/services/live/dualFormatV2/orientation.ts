/**
 * JEENEX LIVE – Dual Format 2.0 Orientation Management Contract (Scaffold Only)
 *
 * Ensures single incoming camera feed remains 16:9 Landscape while computing exact
 * center-crop coordinates for genuine 9:16 Portrait live output without distortion.
 */

import type {DualFormatV2OrientationState} from './types.js';

export interface CenterCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function isLandscapeSource(orientation: DualFormatV2OrientationState): boolean {
  if (orientation.viewportWidth > 0 && orientation.viewportHeight > 0) {
    if (orientation.viewportWidth > orientation.viewportHeight) return true;
  }
  if (orientation.rotationDegrees === 90 || orientation.rotationDegrees === 270) {
    return true;
  }
  if (orientation.physicalOrientation === 'landscape') {
    return true;
  }
  return orientation.cameraWidth > orientation.cameraHeight;
}

/**
 * Computes an even-pixel centered crop rectangle from a landscape source frame
 * into a portrait target ratio (e.g. 16:9 -> 9:16) with zero black bars or stretching.
 */
export function computeCenteredPortraitCropRect(params: {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
}): CenterCropRect {
  const {sourceWidth, sourceHeight, targetWidth, targetHeight} = params;
  if (sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return {x: 0, y: 0, width: Math.max(0, sourceWidth), height: Math.max(0, sourceHeight)};
  }

  const srcRatio = sourceWidth / sourceHeight;
  const dstRatio = targetWidth / targetHeight;

  if (srcRatio > dstRatio) {
    const rawW = sourceHeight * dstRatio;
    const width = Math.max(2, Math.floor(rawW / 2) * 2);
    const height = Math.max(2, Math.floor(sourceHeight / 2) * 2);
    const x = Math.max(0, Math.floor((sourceWidth - width) / 4) * 2);
    return {x, y: 0, width, height};
  }

  const rawH = sourceWidth / dstRatio;
  const width = Math.max(2, Math.floor(sourceWidth / 2) * 2);
  const height = Math.max(2, Math.floor(rawH / 2) * 2);
  const y = Math.max(0, Math.floor((sourceHeight - height) / 4) * 2);
  return {x: 0, y, width, height};
}

export interface DualFormatV2OrientationValidator {
  validateInputOrientation(orientation: DualFormatV2OrientationState): {
    ok: boolean;
    warning: string | null;
  };
}
