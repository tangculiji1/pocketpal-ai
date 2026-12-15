import {neuralAudioPlayer} from '@pocketpalai/react-native-speech/engine-sdk';

import {ttsRuntime} from '../../runtime';
import type {Engine, StreamOptions, StreamingHandle, Voice} from '../../types';
import {extractReadyChunks, splitForSpeech} from './chunker';
import {
  CLOUD_PCM_SAMPLE_RATE,
  CloudTtsError,
  fetchSpeechPcm,
  type CloudSpeechConfig,
} from './client';
import {cloudTtsSettings} from './settings';
import {CLOUD_VOICES} from './voices';

export {CLOUD_VOICES} from './voices';
export {cloudTtsSettings} from './settings';

interface QueuedChunk {
  text: string;
  /** Offset of this chunk in the accumulated stream text. */
  start: number;
}

/**
 * Cloud speech engine: OpenAI-compatible `/v1/audio/speech` synthesis
 * played through the same NeuralAudioPlayer the on-device engines use.
 * Nothing is downloaded and no model is loaded; `loadInto` only claims
 * the runtime slot so a previously loaded neural engine is released.
 *
 * Synthesis of the next chunk starts while the current one plays, so
 * multi-chunk replies don't gap on network latency.
 */
export class CloudEngine implements Engine {
  readonly id = 'cloud' as const;

  /** Abort handle for the utterance currently synthesizing/playing. */
  private activeAbort: AbortController | null = null;
  private generation = 0;

  async isInstalled(): Promise<boolean> {
    await cloudTtsSettings.load();
    return cloudTtsSettings.isConfigured;
  }

  async getVoices(): Promise<Voice[]> {
    await cloudTtsSettings.load();
    const custom = cloudTtsSettings.customVoice.trim();
    const voices = [...CLOUD_VOICES];
    if (custom && !voices.some(v => v.id === custom)) {
      voices.push({id: custom, name: custom, engine: 'cloud'});
    }
    return voices;
  }

  async loadInto(): Promise<void> {
    await cloudTtsSettings.load();
  }

  private async requireConfig(): Promise<CloudSpeechConfig> {
    await cloudTtsSettings.load();
    if (!cloudTtsSettings.isConfigured) {
      throw new CloudTtsError(
        'Cloud voice is not set up yet. Add the service address and API key in the voice settings.',
      );
    }
    return {
      baseUrl: cloudTtsSettings.baseUrl,
      apiKey: cloudTtsSettings.apiKey,
      model: cloudTtsSettings.model,
      speed: cloudTtsSettings.speed,
    };
  }

  async play(text: string, voice: Voice): Promise<void> {
    const chunks = splitForSpeech(text).map((chunkText, i, all) => ({
      text: chunkText,
      start: all.slice(0, i).reduce((n, c) => n + c.length + 1, 0),
    }));
    if (chunks.length === 0) {
      return;
    }
    await ttsRuntime.acquire(this, async () => {
      await this.speakChunks(chunks, voice.id);
    });
  }

  playStreaming(
    voice: Voice,
    waitFor?: Promise<void>,
    streamOpts?: StreamOptions,
  ): StreamingHandle {
    const stopEngine = () => this.stop();
    let buffer = '';
    let appendedChars = 0;
    let dead = false;
    let finalized = false;
    const queue: QueuedChunk[] = [];
    let draining: Promise<void> | null = null;
    let firstError: Error | null = null;
    let chunkIndex = 0;

    const ready = (waitFor ?? Promise.resolve())
      .catch(() => {
        // Swallow stop errors — we still want to start the new stream.
      })
      .then(() =>
        ttsRuntime.acquire(this, async () => {
          await cloudTtsSettings.load();
        }),
      );

    const drain = (): Promise<void> => {
      if (draining) {
        return draining;
      }
      draining = (async () => {
        await ready;
        while (queue.length > 0 && !dead) {
          const batch = queue.splice(0, queue.length);
          try {
            await this.speakChunks(batch, voice.id, chunk => {
              streamOpts?.onProgress?.({
                chunkText: chunk.text,
                streamRange: {
                  start: chunk.start,
                  end: chunk.start + chunk.text.length,
                },
                chunkIndex: chunkIndex++,
                batchIndex: 0,
              });
            });
          } catch (err) {
            if (!dead && !firstError) {
              firstError = err instanceof Error ? err : new Error(String(err));
            }
            queue.length = 0;
            break;
          }
        }
        draining = null;
        // Chunks may have landed while the last batch was playing.
        if (queue.length > 0 && !dead && !firstError) {
          await drain();
        }
      })();
      return draining;
    };

    const enqueue = (texts: string[]) => {
      for (const text of texts) {
        queue.push({text, start: appendedChars});
        appendedChars += text.length + 1;
      }
      if (texts.length > 0) {
        drain().catch(() => {
          // Errors are captured in firstError and rethrown by finalize.
        });
      }
    };

    return {
      appendText(chunk: string) {
        if (dead || finalized) {
          return;
        }
        buffer += chunk;
        const {chunks, rest} = extractReadyChunks(buffer);
        buffer = rest;
        enqueue(chunks);
      },
      async finalize() {
        if (dead) {
          return;
        }
        finalized = true;
        const tail = buffer.trim();
        buffer = '';
        if (tail) {
          enqueue(splitForSpeech(tail));
        }
        await drain();
        if (firstError) {
          throw firstError;
        }
      },
      async cancel() {
        if (dead) {
          return;
        }
        dead = true;
        queue.length = 0;
        buffer = '';
        await stopEngine();
      },
    };
  }

  async stop(): Promise<void> {
    this.generation++;
    this.activeAbort?.abort();
    this.activeAbort = null;
    await neuralAudioPlayer.stop().catch(() => {
      // Player may have nothing loaded; stopping is best-effort.
    });
  }

  /**
   * Synthesize and play chunks in order, fetching one chunk ahead.
   * Throws the first synthesis/playback error (server message included)
   * unless playback was stopped, which resolves quietly.
   */
  private async speakChunks(
    chunks: QueuedChunk[],
    voiceId: string,
    onChunkStart?: (chunk: QueuedChunk) => void,
  ): Promise<void> {
    const config = await this.requireConfig();
    const generation = ++this.generation;
    const abort = new AbortController();
    this.activeAbort = abort;
    const utterance = {};
    cloudTtsSettings.setLastError(null);

    let nextFetch: Promise<Float32Array> | null = null;
    const startFetch = (index: number): Promise<Float32Array> =>
      fetchSpeechPcm(config, chunks[index].text, voiceId, {
        signal: abort.signal,
      });

    try {
      nextFetch = startFetch(0);
      // The lookahead promise is awaited in the loop; this catch only
      // keeps a stop-abort from surfacing as an unhandled rejection.
      nextFetch.catch(() => {});
      for (let i = 0; i < chunks.length; i++) {
        const currentFetch = nextFetch;
        if (!currentFetch) {
          break;
        }
        const samples = await currentFetch;
        if (generation !== this.generation) {
          return; // stopped while synthesizing
        }
        nextFetch = i + 1 < chunks.length ? startFetch(i + 1) : null;
        nextFetch?.catch(() => {});
        onChunkStart?.(chunks[i]);
        await neuralAudioPlayer.play(
          {
            samples,
            sampleRate: CLOUD_PCM_SAMPLE_RATE,
            channels: 1,
            duration: samples.length / CLOUD_PCM_SAMPLE_RATE,
          },
          {ducking: true},
          utterance,
        );
        if (generation !== this.generation) {
          return; // stopped while playing
        }
      }
    } catch (err) {
      if (generation !== this.generation || abort.signal.aborted) {
        return; // stop() interrupted us — not an error
      }
      const error = err instanceof Error ? err : new Error(String(err));
      cloudTtsSettings.setLastError(error.message);
      throw error;
    } finally {
      if (this.activeAbort === abort) {
        this.activeAbort = null;
      }
      await neuralAudioPlayer.endUtterance(utterance).catch(() => {});
    }
  }
}
