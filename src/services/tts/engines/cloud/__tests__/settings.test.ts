import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';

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

import {cloudTtsSettings} from '../settings';

describe('cloudTtsSettings', () => {
  beforeEach(async () => {
    cloudTtsSettings._resetForTests();
    await AsyncStorage.clear();
    jest.clearAllMocks();
    (Keychain.getGenericPassword as jest.Mock).mockResolvedValue(false);
  });

  it('starts unconfigured with sensible defaults', async () => {
    await cloudTtsSettings.load();
    expect(cloudTtsSettings.baseUrl).toBe('https://api.openai.com/v1');
    expect(cloudTtsSettings.model).toBe('gpt-4o-mini-tts');
    expect(cloudTtsSettings.speed).toBe(1);
    expect(cloudTtsSettings.isConfigured).toBe(false);
  });

  it('persists non-secret settings to AsyncStorage, never the key', async () => {
    await cloudTtsSettings.load();
    cloudTtsSettings.setBaseUrl('https://openminds.one');
    cloudTtsSettings.setModel('tts-1');
    cloudTtsSettings.setCustomVoice('my-voice');
    cloudTtsSettings.setSpeed(0.9);
    await cloudTtsSettings.setApiKey('sk-secret');

    const raw = await AsyncStorage.getItem('cloud-tts-settings');
    expect(raw).toContain('openminds.one');
    expect(raw).not.toContain('sk-secret');
    expect(Keychain.setGenericPassword).toHaveBeenCalledWith(
      'cloud-tts',
      'sk-secret',
      {service: 'cloud-tts-api-key'},
    );
    expect(cloudTtsSettings.isConfigured).toBe(true);
  });

  it('loads persisted settings and the keychain secret', async () => {
    await AsyncStorage.setItem(
      'cloud-tts-settings',
      JSON.stringify({
        baseUrl: 'https://relay.example.com/v1',
        model: 'tts-1-hd',
        customVoice: 'warm',
        speed: 1.1,
      }),
    );
    (Keychain.getGenericPassword as jest.Mock).mockResolvedValue({
      username: 'cloud-tts',
      password: 'sk-from-keychain',
    });

    await cloudTtsSettings.load();
    expect(cloudTtsSettings.baseUrl).toBe('https://relay.example.com/v1');
    expect(cloudTtsSettings.model).toBe('tts-1-hd');
    expect(cloudTtsSettings.customVoice).toBe('warm');
    expect(cloudTtsSettings.speed).toBe(1.1);
    expect(cloudTtsSettings.apiKey).toBe('sk-from-keychain');
    expect(cloudTtsSettings.isConfigured).toBe(true);
  });

  it('clearing the key removes it from the keychain', async () => {
    await cloudTtsSettings.load();
    await cloudTtsSettings.setApiKey('sk-secret');
    await cloudTtsSettings.setApiKey('');
    expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
      service: 'cloud-tts-api-key',
    });
    expect(cloudTtsSettings.apiKey).toBe('');
    expect(cloudTtsSettings.isConfigured).toBe(false);
  });

  it('clamps speed to the API range', async () => {
    await cloudTtsSettings.load();
    cloudTtsSettings.setSpeed(10);
    expect(cloudTtsSettings.speed).toBe(4);
    cloudTtsSettings.setSpeed(0.01);
    expect(cloudTtsSettings.speed).toBe(0.25);
  });
});
