import type {LiveCaptionLanguage} from '../types/app';

export interface SpectralSpeechAnalysis {
  isSpeechCandidate: boolean;
  speechEnergy: number;
  lowEnergy: number;
  highEnergy: number;
  speechRatio: number;
  snrRatio: number;
}

/**
 * Analyzes an FFT magnitude spectrum (Uint8Array from AnalyserNode.getByteFrequencyData)
 * to separate intelligible primary speaker speech (300Hz-3000Hz) from:
 * - Low-frequency hum (fan, AC, refrigerator, mixer/grinder motor rumble < 220Hz)
 * - High-frequency metallic transients (spoons, steel plates, utensils clanking > 4200Hz)
 * - Quiet room silence / background TV murmur
 */
export function analyzeAudioSpectrumForSpeech(
  frequencyBins: Uint8Array,
  sampleRate: number,
  fftSize: number,
  noiseFloorEnergy = 18
): SpectralSpeechAnalysis {
  if (frequencyBins.length === 0 || sampleRate <= 0 || fftSize <= 0) {
    return {
      isSpeechCandidate: false,
      speechEnergy: 0,
      lowEnergy: 0,
      highEnergy: 0,
      speechRatio: 0,
      snrRatio: 0,
    };
  }

  const binHz = sampleRate / fftSize;

  let lowSum = 0;
  let lowCount = 0;
  let speechSum = 0;
  let speechCount = 0;
  let highSum = 0;
  let highCount = 0;

  for (let i = 0; i < frequencyBins.length; i += 1) {
    const freq = i * binHz;
    const val = frequencyBins[i] ?? 0;

    if (freq >= 40 && freq < 220) {
      lowSum += val;
      lowCount += 1;
    } else if (freq >= 300 && freq <= 3000) {
      speechSum += val;
      speechCount += 1;
    } else if (freq >= 4200 && freq <= 9000) {
      highSum += val;
      highCount += 1;
    }
  }

  const lowEnergy = lowCount > 0 ? lowSum / lowCount : 0;
  const speechEnergy = speechCount > 0 ? speechSum / speechCount : 0;
  const highEnergy = highCount > 0 ? highSum / highCount : 0;

  const totalBands = lowEnergy + speechEnergy + highEnergy;
  const speechRatio = totalBands > 0 ? speechEnergy / totalBands : 0;
  const safeFloor = Math.max(noiseFloorEnergy, 14);
  const snrRatio = speechEnergy / safeFloor;

  // Reject utensil clanks (metallic high-frequency spikes exceeding vocal band)
  const highDominatedClatter = highEnergy > speechEnergy * 1.15 && speechEnergy < 115;
  // Reject fan/mixer/grinder low-frequency drone dominating the mid-band
  const lowDominatedHum = lowEnergy > speechEnergy * 1.45 && speechRatio < 0.36;

  const isSpeechCandidate =
    speechEnergy >= 26 &&
    snrRatio >= 1.35 &&
    speechRatio >= 0.34 &&
    !highDominatedClatter &&
    !lowDominatedHum;

  return {
    isSpeechCandidate,
    speechEnergy,
    lowEnergy,
    highEnergy,
    speechRatio,
    snrRatio,
  };
}

/**
 * Evaluates frame-level speech energy history across a candidate utterance window
 * so flat constant mechanical drone (fan/mixer) and single <250ms clank impulses are dropped locally.
 */
export function isUtteranceEnvelopeValid(params: {
  speechFrameCount: number;
  totalFrameCount: number;
  frameSpeechEnergies: number[];
  minSpeechFrames?: number;
}): boolean {
  const minSpeechFrames = params.minSpeechFrames ?? 4;
  if (params.speechFrameCount < minSpeechFrames || params.totalFrameCount === 0) {
    return false;
  }

  const speechFrameRatio = params.speechFrameCount / params.totalFrameCount;
  if (speechFrameRatio < 0.22) {
    return false;
  }

  const active = params.frameSpeechEnergies.filter((e) => e > 0);
  if (active.length < minSpeechFrames) {
    return false;
  }

  const mean = active.reduce((acc, v) => acc + v, 0) / active.length;
  if (mean < 25) {
    return false;
  }

  // Real human speech has syllabic amplitude modulation; constant fan/mixer noise is nearly flat
  const maxVal = Math.max(...active);
  const minVal = Math.min(...active);
  const dynamicSpread = mean > 0 ? (maxVal - minVal) / mean : 0;

  return dynamicSpread >= 0.14 || maxVal >= 72;
}

function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  const BufferCtor = (globalThis as {Buffer?: {from(data: Uint8Array): {toString(enc: string): string}}}).Buffer;
  if (typeof btoa !== 'function' && BufferCtor) {
    return BufferCtor.from(bytes).toString('base64');
  }

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Downsamples Float32 PCM audio chunks to 16kHz mono 16-bit WAV and returns base64 + mimeType.
 */
export function encodePcmChunksToWavBase64(
  chunks: Float32Array[],
  sourceSampleRate: number,
  targetSampleRate = 16000
): {base64: string; mimeType: 'audio/wav'; durationMs: number} {
  const totalSamples = chunks.reduce((sum, arr) => sum + arr.length, 0);
  if (totalSamples === 0 || sourceSampleRate <= 0) {
    throw new Error('Cannot encode empty PCM audio buffer.');
  }

  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.floor(totalSamples / ratio));
  const resampled = new Int16Array(outputLength);

  for (let i = 0; i < outputLength; i += 1) {
    const startIdx = Math.floor(i * ratio);
    const endIdx = Math.min(totalSamples, Math.max(startIdx + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = startIdx; j < endIdx; j += 1) {
      sum += merged[j] ?? 0;
    }
    const avg = Math.max(-1, Math.min(1, sum / (endIdx - startIdx)));
    resampled[i] = avg < 0 ? Math.round(avg * 32768) : Math.round(avg * 32767);
  }

  const dataByteLength = resampled.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (pos: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(pos + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let bytePos = 44;
  for (let i = 0; i < resampled.length; i += 1) {
    view.setInt16(bytePos, resampled[i] ?? 0, true);
    bytePos += 2;
  }

  return {
    base64: encodeUint8ArrayToBase64(new Uint8Array(buffer)),
    mimeType: 'audio/wav',
    durationMs: Math.round((outputLength / targetSampleRate) * 1000),
  };
}

export interface LiveSpeechCaptionerOptions {
  stream: MediaStream;
  language: LiveCaptionLanguage;
  onTranscribeChunk: (payload: {
    audioBase64: string;
    mimeType: string;
    language: LiveCaptionLanguage;
  }) => Promise<{text: string | null; ignored: boolean; reason: string | null}>;
  onCaptionText: (text: string) => void;
  onStatusChange?: (status: 'idle' | 'listening' | 'transcribing' | 'error') => void;
  onError?: (message: string) => void;
}

export class LiveSpeechCaptioner {
  private language: LiveCaptionLanguage;
  private readonly onTranscribeChunk: LiveSpeechCaptionerOptions['onTranscribeChunk'];
  private readonly onCaptionText: LiveSpeechCaptionerOptions['onCaptionText'];
  private readonly onStatusChange?: LiveSpeechCaptionerOptions['onStatusChange'];
  private readonly onError?: LiveSpeechCaptionerOptions['onError'];

  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  private noiseFloorEnergy = 20;
  private activeChunks: Float32Array[] = [];
  private activeSpeechFrames = 0;
  private activeTotalFrames = 0;
  private activeSpeechEnergies: number[] = [];
  private silenceFramesAfterSpeech = 0;
  private isCapturingUtterance = false;

  private pendingQueue: Array<{chunks: Float32Array[]; sampleRate: number}> = [];
  private isProcessingQueue = false;
  private disposed = false;
  private captionClearTimer: number | null = null;

  constructor(options: LiveSpeechCaptionerOptions) {
    this.language = options.language;
    this.onTranscribeChunk = options.onTranscribeChunk;
    this.onCaptionText = options.onCaptionText;
    this.onStatusChange = options.onStatusChange;
    this.onError = options.onError;

    this.startAudioPipeline(options.stream);
  }

  public setLanguage(language: LiveCaptionLanguage): void {
    this.language = language;
  }

  private resetUtteranceBuffer(): void {
    this.activeChunks = [];
    this.activeSpeechFrames = 0;
    this.activeTotalFrames = 0;
    this.activeSpeechEnergies = [];
    this.silenceFramesAfterSpeech = 0;
    this.isCapturingUtterance = false;
  }

  private startAudioPipeline(stream: MediaStream): void {
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0 || typeof window === 'undefined') {
      this.onStatusChange?.('idle');
      return;
    }

    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext})
        .webkitAudioContext;

    if (!AudioContextCtor) {
      this.onStatusChange?.('idle');
      return;
    }

    try {
      const ctx = new AudioContextCtor();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      const source = ctx.createMediaStreamSource(audioOnlyStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;

      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      const freqBins = new Uint8Array(analyser.frequencyBinCount);

      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        if (this.disposed) return;
        const input = event.inputBuffer.getChannelData(0);
        if (!input || input.length === 0) return;

        analyser.getByteFrequencyData(freqBins);
        const analysis = analyzeAudioSpectrumForSpeech(
          freqBins,
          ctx.sampleRate,
          analyser.fftSize,
          this.noiseFloorEnergy
        );

        if (!analysis.isSpeechCandidate) {
          // Adapt noise floor slowly during background silence/appliances
          this.noiseFloorEnergy =
            this.noiseFloorEnergy * 0.92 +
            Math.max(12, analysis.speechEnergy) * 0.08;
        }

        if (analysis.isSpeechCandidate) {
          if (!this.isCapturingUtterance) {
            this.isCapturingUtterance = true;
          }
          this.activeChunks.push(new Float32Array(input));
          this.activeSpeechFrames += 1;
          this.activeTotalFrames += 1;
          this.activeSpeechEnergies.push(analysis.speechEnergy);
          this.silenceFramesAfterSpeech = 0;
        } else if (this.isCapturingUtterance) {
          this.activeChunks.push(new Float32Array(input));
          this.activeTotalFrames += 1;
          this.silenceFramesAfterSpeech += 1;
        }

        // Flush utterance after ~550ms trailing pause (6 frames @ ~90ms) or max ~3.1s (34 frames)
        const maxFramesReached = this.activeTotalFrames >= 34;
        const trailingPauseReached =
          this.isCapturingUtterance && this.silenceFramesAfterSpeech >= 6;

        if (maxFramesReached || trailingPauseReached) {
          const valid = isUtteranceEnvelopeValid({
            speechFrameCount: this.activeSpeechFrames,
            totalFrameCount: this.activeTotalFrames,
            frameSpeechEnergies: this.activeSpeechEnergies,
            minSpeechFrames: 4,
          });
          const capturedChunks = this.activeChunks;
          this.resetUtteranceBuffer();

          if (valid && capturedChunks.length > 0) {
            if (this.pendingQueue.length >= 2) {
              this.pendingQueue.shift();
            }
            this.pendingQueue.push({
              chunks: capturedChunks,
              sampleRate: ctx.sampleRate,
            });
            void this.drainQueue();
          }
        }
      };

      source.connect(analyser);
      analyser.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      this.audioCtx = ctx;
      this.sourceNode = source;
      this.analyser = analyser;
      this.processor = processor;
      this.silentGain = silentGain;
      this.onStatusChange?.('listening');
    } catch (error) {
      this.onStatusChange?.('error');
      this.onError?.(
        error instanceof Error
          ? error.message
          : 'Unable to initialize microphone speech captioner.'
      );
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.isProcessingQueue || this.disposed) return;
    this.isProcessingQueue = true;

    try {
      while (this.pendingQueue.length > 0 && !this.disposed) {
        const next = this.pendingQueue.shift();
        if (!next) continue;

        this.onStatusChange?.('transcribing');
        const encoded = encodePcmChunksToWavBase64(next.chunks, next.sampleRate, 16000);

        try {
          const res = await this.onTranscribeChunk({
            audioBase64: encoded.base64,
            mimeType: encoded.mimeType,
            language: this.language,
          });
          if (!this.disposed && !res.ignored && res.text && res.text.trim()) {
            this.onCaptionText(res.text.trim());
            if (this.captionClearTimer !== null) {
              window.clearTimeout(this.captionClearTimer);
            }
            this.captionClearTimer = window.setTimeout(() => {
              if (!this.disposed) {
                this.onCaptionText('');
              }
            }, 5200);
          }
        } catch (err) {
          this.onStatusChange?.('error');
          this.onError?.(
            err instanceof Error ? err.message : 'Caption transcription request failed.'
          );
        }
      }
    } finally {
      this.isProcessingQueue = false;
      if (!this.disposed) {
        this.onStatusChange?.('listening');
      }
    }
  }

  public stop(): void {
    this.disposed = true;
    this.pendingQueue = [];
    this.resetUtteranceBuffer();
    if (this.captionClearTimer !== null) {
      window.clearTimeout(this.captionClearTimer);
      this.captionClearTimer = null;
    }
    try {
      if (this.processor) {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      }
      this.analyser?.disconnect();
      this.sourceNode?.disconnect();
      this.silentGain?.disconnect();
      if (this.audioCtx) {
        void this.audioCtx.close().catch(() => undefined);
      }
    } catch {
      // Ignore cleanup errors
    }
    this.processor = null;
    this.analyser = null;
    this.sourceNode = null;
    this.silentGain = null;
    this.audioCtx = null;
    this.onStatusChange?.('idle');
  }
}
