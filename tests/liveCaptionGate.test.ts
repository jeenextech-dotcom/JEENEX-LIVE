import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeAudioSpectrumForSpeech,
  encodePcmChunksToWavBase64,
  isUtteranceEnvelopeValid,
} from '../src/services/liveSpeechCaptioner.ts';

function buildSpectrum(params: {
  sampleRate: number;
  fftSize: number;
  lowVal: number;
  speechVal: number;
  highVal: number;
}): Uint8Array {
  const binCount = params.fftSize / 2;
  const bins = new Uint8Array(binCount);
  const binHz = params.sampleRate / params.fftSize;

  for (let i = 0; i < binCount; i += 1) {
    const freq = i * binHz;
    if (freq >= 40 && freq < 220) {
      bins[i] = params.lowVal;
    } else if (freq >= 300 && freq <= 3000) {
      bins[i] = params.speechVal;
    } else if (freq >= 4200 && freq <= 9000) {
      bins[i] = params.highVal;
    }
  }
  return bins;
}

test('analyzeAudioSpectrumForSpeech rejects kitchen utensil clatter, fan/mixer hum, and low room noise while accepting clear speech', () => {
  const sampleRate = 48000;
  const fftSize = 1024;

  // 1. Metallic spoon/plate clank (>4200Hz spike)
  const utensilClatter = buildSpectrum({
    sampleRate,
    fftSize,
    lowVal: 18,
    speechVal: 42,
    highVal: 170,
  });
  const utensilRes = analyzeAudioSpectrumForSpeech(utensilClatter, sampleRate, fftSize, 20);
  assert.equal(utensilRes.isSpeechCandidate, false);

  // 2. Fan / mixer / grinder low-frequency drone (<220Hz)
  const mixerDrone = buildSpectrum({
    sampleRate,
    fftSize,
    lowVal: 145,
    speechVal: 55,
    highVal: 15,
  });
  const mixerRes = analyzeAudioSpectrumForSpeech(mixerDrone, sampleRate, fftSize, 20);
  assert.equal(mixerRes.isSpeechCandidate, false);

  // 3. Quiet background chatter below noise floor
  const faintMurmur = buildSpectrum({
    sampleRate,
    fftSize,
    lowVal: 15,
    speechVal: 24,
    highVal: 10,
  });
  const murmurRes = analyzeAudioSpectrumForSpeech(faintMurmur, sampleRate, fftSize, 22);
  assert.equal(murmurRes.isSpeechCandidate, false);

  // 4. Clear primary speaker speech (dominant 300Hz-3000Hz energy above floor)
  const clearVoice = buildSpectrum({
    sampleRate,
    fftSize,
    lowVal: 24,
    speechVal: 132,
    highVal: 22,
  });
  const voiceRes = analyzeAudioSpectrumForSpeech(clearVoice, sampleRate, fftSize, 20);
  assert.equal(voiceRes.isSpeechCandidate, true);
  assert.ok(voiceRes.speechRatio > 0.65);
});

test('isUtteranceEnvelopeValid rejects short impulsive clanks and flat steady mechanical hum', () => {
  // Single transient spoon drop (< 4 frames)
  assert.equal(
    isUtteranceEnvelopeValid({
      speechFrameCount: 2,
      totalFrameCount: 8,
      frameSpeechEnergies: [110, 95],
      minSpeechFrames: 4,
    }),
    false
  );

  // Flat steady motor hum with zero modulation
  assert.equal(
    isUtteranceEnvelopeValid({
      speechFrameCount: 10,
      totalFrameCount: 12,
      frameSpeechEnergies: [42, 43, 42, 42, 43, 42, 42, 43, 42, 42],
      minSpeechFrames: 4,
    }),
    false
  );

  // Natural spoken Hindi/English phrase with clear syllabic modulation
  assert.equal(
    isUtteranceEnvelopeValid({
      speechFrameCount: 8,
      totalFrameCount: 12,
      frameSpeechEnergies: [48, 92, 65, 118, 54, 105, 88, 60],
      minSpeechFrames: 4,
    }),
    true
  );
});

test('encodePcmChunksToWavBase64 produces valid RIFF/WAVE 16kHz mono PCM base64 output', () => {
  const sourceSampleRate = 48000;
  const chunk = new Float32Array(sourceSampleRate * 0.5);
  for (let i = 0; i < chunk.length; i += 1) {
    chunk[i] = Math.sin((2 * Math.PI * 440 * i) / sourceSampleRate) * 0.5;
  }

  const encoded = encodePcmChunksToWavBase64([chunk], sourceSampleRate, 16000);
  assert.equal(encoded.mimeType, 'audio/wav');
  assert.ok(encoded.durationMs >= 490 && encoded.durationMs <= 510);

  const bytes = Buffer.from(encoded.base64, 'base64');
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(bytes.readUInt32LE(24), 16000);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt16LE(34), 16);
});
