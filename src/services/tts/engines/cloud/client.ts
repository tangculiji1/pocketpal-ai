/**
 * OpenAI-compatible cloud speech client.
 *
 * POST {baseUrl}/audio/speech with `response_format: 'pcm'` returns raw
 * 24 kHz 16-bit mono PCM, which the app's existing NeuralAudioPlayer can
 * play directly — no decoder or new native dependency needed.
 */

export const CLOUD_PCM_SAMPLE_RATE = 24000;

/** Per-chunk request timeout; a hung relay must not wedge playback. */
const REQUEST_TIMEOUT_MS = 60_000;

export interface CloudSpeechConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  speed: number;
}

export class CloudTtsError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'CloudTtsError';
    this.status = status;
  }
}

/**
 * Accept the address in whatever shape the user pastes it:
 * `https://host`, `https://host/v1`, or with a trailing slash. The
 * speech endpoint always hangs off the `/v1` root.
 */
export function buildSpeechUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new CloudTtsError('Cloud voice service address is empty.');
  }
  const root = /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
  return `${root}/audio/speech`;
}

export interface SpeechRequest {
  url: string;
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
  };
}

export function buildSpeechRequest(
  config: CloudSpeechConfig,
  text: string,
  voiceId: string,
): SpeechRequest {
  return {
    url: buildSpeechUrl(config.baseUrl),
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: config.model.trim(),
        input: text,
        voice: voiceId,
        response_format: 'pcm',
        speed: config.speed,
      }),
    },
  };
}

/**
 * Pull the server's own error message out of an error response so the
 * user sees why synthesis failed (bad key, unknown model, quota…)
 * instead of a bare status code. Handles the OpenAI error envelope
 * (`{error: {message}}`), a plain `{message}`, and non-JSON bodies.
 */
export function parseErrorMessage(status: number, bodyText: string): string {
  const fallback = `Cloud voice request failed (HTTP ${status}).`;
  const text = bodyText.trim();
  if (!text) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(text) as {
      error?: {message?: unknown} | string;
      message?: unknown;
    };
    const fromError =
      typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
    const message =
      typeof fromError === 'string' && fromError.trim()
        ? fromError
        : typeof parsed.message === 'string' && parsed.message.trim()
          ? parsed.message
          : null;
    return message ? `${message} (HTTP ${status})` : fallback;
  } catch {
    // Non-JSON body: surface a trimmed excerpt, it is usually the reason.
    return `${text.slice(0, 300)} (HTTP ${status})`;
  }
}

/** Convert little-endian signed 16-bit PCM to float samples in [-1, 1]. */
export function pcm16ToFloat32(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  const count = Math.floor(buffer.byteLength / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = view.getInt16(i * 2, true) / 32768;
  }
  return samples;
}

type FetchLike = (
  url: string,
  init: SpeechRequest['init'] & {signal?: AbortSignal},
) => Promise<{
  ok: boolean;
  status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}>;

/**
 * Synthesize one text chunk and return float PCM samples.
 * Throws CloudTtsError with the server's message on HTTP failure, and
 * rethrows aborts untouched so stop() stays silent.
 */
export async function fetchSpeechPcm(
  config: CloudSpeechConfig,
  text: string,
  voiceId: string,
  opts?: {signal?: AbortSignal; fetchImpl?: FetchLike},
): Promise<Float32Array> {
  const request = buildSpeechRequest(config, text, voiceId);
  const fetchImpl = opts?.fetchImpl ?? (fetch as unknown as FetchLike);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  opts?.signal?.addEventListener('abort', onExternalAbort);
  if (opts?.signal?.aborted) {
    controller.abort();
  }

  try {
    const response = await fetchImpl(request.url, {
      ...request.init,
      signal: controller.signal,
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      throw new CloudTtsError(
        parseErrorMessage(response.status, bodyText),
        response.status,
      );
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 2) {
      throw new CloudTtsError(
        'Cloud voice service returned no audio. Check the model and voice names.',
      );
    }
    return pcm16ToFloat32(buffer);
  } catch (err) {
    if (err instanceof CloudTtsError) {
      throw err;
    }
    if (opts?.signal?.aborted) {
      throw err; // user pressed stop — not an error to surface
    }
    if (controller.signal.aborted) {
      throw new CloudTtsError(
        'Cloud voice request timed out. Check the service address and network.',
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new CloudTtsError(`Cloud voice request failed: ${message}`);
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener('abort', onExternalAbort);
  }
}
