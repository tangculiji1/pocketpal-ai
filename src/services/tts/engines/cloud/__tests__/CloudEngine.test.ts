import {neuralAudioPlayer} from '@pocketpalai/react-native-speech/engine-sdk';

jest.mock('@react-native-async-storage/async-storage', () => {
  const values = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => values.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        values.set(key, value);
      }),
      clear: jest.fn(async () => values.clear()),
    },
  };
});

import {CloudEngine} from '..';
import {cloudTtsSettings} from '../settings';
import type {Voice} from '../../../types';

const VOICE: Voice = {id: 'coral', name: 'Coral', engine: 'cloud'};

const pcmBuffer = (samples = 2400) => {
  const buffer = new ArrayBuffer(samples * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples; i++) {
    view.setInt16(i * 2, 4096, true);
  }
  return buffer;
};

const okResponse = () => ({
  ok: true,
  status: 200,
  arrayBuffer: () => Promise.resolve(pcmBuffer()),
  text: () => Promise.resolve(''),
});

describe('CloudEngine', () => {
  const fetchMock = jest.fn();

  beforeEach(async () => {
    jest.clearAllMocks();
    cloudTtsSettings._resetForTests();
    cloudTtsSettings.loaded = true;
    cloudTtsSettings.setBaseUrl('https://relay.example.com');
    await cloudTtsSettings.setApiKey('sk-test');
    fetchMock.mockImplementation(() => Promise.resolve(okResponse()));
    global.fetch = fetchMock as unknown as typeof fetch;
    (neuralAudioPlayer.play as jest.Mock).mockResolvedValue(undefined);
    (neuralAudioPlayer.stop as jest.Mock).mockResolvedValue(undefined);
    (neuralAudioPlayer.endUtterance as jest.Mock).mockResolvedValue(undefined);
  });

  it('lists preset voices plus the custom voice', async () => {
    const engine = new CloudEngine();
    const voices = await engine.getVoices();
    expect(voices[0].id).toBe('coral');
    expect(voices.every(v => v.engine === 'cloud')).toBe(true);

    cloudTtsSettings.setCustomVoice('warm-sister');
    const withCustom = await engine.getVoices();
    expect(withCustom[withCustom.length - 1].id).toBe('warm-sister');
  });

  it('plays synthesized PCM through the neural player', async () => {
    const engine = new CloudEngine();
    await engine.play('你好呀。', VOICE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://relay.example.com/v1/audio/speech');
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'gpt-4o-mini-tts',
      input: '你好呀。',
      voice: 'coral',
      response_format: 'pcm',
    });
    expect(init.headers.Authorization).toBe('Bearer sk-test');
    expect(neuralAudioPlayer.play).toHaveBeenCalledWith(
      expect.objectContaining({sampleRate: 24000, channels: 1}),
      {ducking: true},
      expect.anything(),
    );
  });

  it('throws a setup hint when no key is configured', async () => {
    await cloudTtsSettings.setApiKey('');
    const engine = new CloudEngine();
    await expect(engine.play('你好。', VOICE)).rejects.toThrow(/not set up/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces the server error and records it for the settings sheet', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({
        ok: false,
        status: 401,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        text: () =>
          Promise.resolve(
            JSON.stringify({error: {message: 'Incorrect API key'}}),
          ),
      }),
    );
    const engine = new CloudEngine();
    await expect(engine.play('你好。', VOICE)).rejects.toThrow(
      'Incorrect API key (HTTP 401)',
    );
    expect(cloudTtsSettings.lastError).toBe('Incorrect API key (HTTP 401)');
    expect(neuralAudioPlayer.play).not.toHaveBeenCalled();
  });

  it('streams sentences as they complete and flushes on finalize', async () => {
    const engine = new CloudEngine();
    const progress: string[] = [];
    const handle = engine.playStreaming(VOICE, undefined, {
      onProgress: event => progress.push(event.chunkText),
    });
    handle.appendText('第一句。');
    handle.appendText('第二句还没');
    handle.appendText('写完。');
    await handle.finalize();

    const inputs = fetchMock.mock.calls.map(
      call => JSON.parse(call[1].body).input,
    );
    expect(inputs).toEqual(['第一句。', '第二句还没写完。']);
    expect(progress).toEqual(['第一句。', '第二句还没写完。']);
  });

  it('cancel stops playback and finalize stays quiet', async () => {
    let releasePlay: () => void = () => {};
    (neuralAudioPlayer.play as jest.Mock).mockImplementation(
      () =>
        new Promise<void>(resolve => {
          releasePlay = resolve;
        }),
    );
    const engine = new CloudEngine();
    const handle = engine.playStreaming(VOICE);
    handle.appendText('慢慢念这一句。');
    // Let synthesis finish and playback start.
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    const cancelled = handle.cancel();
    releasePlay();
    await cancelled;
    await expect(handle.finalize()).resolves.toBeUndefined();
    expect(neuralAudioPlayer.stop).toHaveBeenCalled();
  });

  it('stop during synthesis resolves play without an error', async () => {
    fetchMock.mockImplementation(
      (_url: string, init: {signal: AbortSignal}) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const engine = new CloudEngine();
    const playing = engine.play('你好呀。', VOICE);
    await new Promise(r => setImmediate(r));
    await engine.stop();
    await expect(playing).resolves.toBeUndefined();
    expect(cloudTtsSettings.lastError).toBeNull();
  });
});
