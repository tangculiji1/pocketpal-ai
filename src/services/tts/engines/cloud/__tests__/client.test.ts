import {
  buildSpeechRequest,
  buildSpeechUrl,
  CloudTtsError,
  fetchSpeechPcm,
  parseErrorMessage,
  pcm16ToFloat32,
} from '../client';

const config = {
  baseUrl: 'https://relay.example.com',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini-tts',
  speed: 0.9,
};

describe('buildSpeechUrl', () => {
  it('appends /v1/audio/speech to a bare host', () => {
    expect(buildSpeechUrl('https://api.openai.com')).toBe(
      'https://api.openai.com/v1/audio/speech',
    );
  });

  it('keeps an existing /v1 root', () => {
    expect(buildSpeechUrl('https://openminds.one/v1')).toBe(
      'https://openminds.one/v1/audio/speech',
    );
  });

  it('strips trailing slashes and whitespace', () => {
    expect(buildSpeechUrl('  https://relay.example.com/v1/  ')).toBe(
      'https://relay.example.com/v1/audio/speech',
    );
    expect(buildSpeechUrl('https://relay.example.com/')).toBe(
      'https://relay.example.com/v1/audio/speech',
    );
  });

  it('throws on an empty address', () => {
    expect(() => buildSpeechUrl('   ')).toThrow(CloudTtsError);
  });
});

describe('buildSpeechRequest', () => {
  it('builds the OpenAI-compatible PCM request', () => {
    const request = buildSpeechRequest(config, '你好', 'coral');
    expect(request.url).toBe('https://relay.example.com/v1/audio/speech');
    expect(request.init.method).toBe('POST');
    expect(request.init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test',
    });
    expect(JSON.parse(request.init.body)).toEqual({
      model: 'gpt-4o-mini-tts',
      input: '你好',
      voice: 'coral',
      response_format: 'pcm',
      speed: 0.9,
    });
  });
});

describe('parseErrorMessage', () => {
  it('extracts the OpenAI error envelope message', () => {
    expect(
      parseErrorMessage(
        401,
        JSON.stringify({error: {message: 'Incorrect API key provided'}}),
      ),
    ).toBe('Incorrect API key provided (HTTP 401)');
  });

  it('handles a string error and a top-level message', () => {
    expect(parseErrorMessage(400, JSON.stringify({error: 'bad voice'}))).toBe(
      'bad voice (HTTP 400)',
    );
    expect(
      parseErrorMessage(429, JSON.stringify({message: 'quota exceeded'})),
    ).toBe('quota exceeded (HTTP 429)');
  });

  it('surfaces non-JSON bodies and falls back on empty ones', () => {
    expect(parseErrorMessage(502, 'upstream down')).toBe(
      'upstream down (HTTP 502)',
    );
    expect(parseErrorMessage(500, '')).toBe(
      'Cloud voice request failed (HTTP 500).',
    );
  });
});

describe('pcm16ToFloat32', () => {
  it('converts little-endian int16 samples', () => {
    const buffer = new ArrayBuffer(6);
    const view = new DataView(buffer);
    view.setInt16(0, 0, true);
    view.setInt16(2, 16384, true);
    view.setInt16(4, -32768, true);
    expect(Array.from(pcm16ToFloat32(buffer))).toEqual([0, 0.5, -1]);
  });

  it('ignores a trailing odd byte', () => {
    expect(pcm16ToFloat32(new ArrayBuffer(3))).toHaveLength(1);
  });
});

describe('fetchSpeechPcm', () => {
  const pcmResponse = () => {
    const buffer = new ArrayBuffer(4);
    new DataView(buffer).setInt16(0, 8192, true);
    return {
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(buffer),
      text: () => Promise.resolve(''),
    };
  };

  it('returns float samples on success', async () => {
    const fetchImpl = jest.fn(() => Promise.resolve(pcmResponse()));
    const samples = await fetchSpeechPcm(config, 'hi', 'nova', {fetchImpl});
    expect(samples).toHaveLength(2);
    expect(samples[0]).toBeCloseTo(0.25);
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://relay.example.com/v1/audio/speech',
      expect.objectContaining({method: 'POST'}),
    );
  });

  it('throws the server message on HTTP failure', async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve({
        ok: false,
        status: 404,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        text: () =>
          Promise.resolve(
            JSON.stringify({error: {message: 'model not found'}}),
          ),
      }),
    );
    await expect(
      fetchSpeechPcm(config, 'hi', 'nova', {fetchImpl}),
    ).rejects.toThrow('model not found (HTTP 404)');
  });

  it('wraps network failures with context', async () => {
    const fetchImpl = jest.fn(() =>
      Promise.reject(new Error('Network request failed')),
    );
    await expect(
      fetchSpeechPcm(config, 'hi', 'nova', {fetchImpl}),
    ).rejects.toThrow('Cloud voice request failed: Network request failed');
  });

  it('rejects empty audio', async () => {
    const fetchImpl = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        text: () => Promise.resolve(''),
      }),
    );
    await expect(
      fetchSpeechPcm(config, 'hi', 'nova', {fetchImpl}),
    ).rejects.toThrow(/returned no audio/);
  });
});
