import AsyncStorage from '@react-native-async-storage/async-storage';
import {makeAutoObservable, runInAction} from 'mobx';
import * as Keychain from 'react-native-keychain';

/**
 * Cloud TTS settings.
 *
 * Non-secret fields (service address, model, custom voice, speed) persist
 * in AsyncStorage. The API key lives in the iOS Keychain / Android
 * Keystore via react-native-keychain — the same pattern the MCP
 * connectors use — and is only ever held in memory here. It is never
 * written to AsyncStorage or any other plain store.
 */

const STORAGE_KEY = 'cloud-tts-settings';
const KEYCHAIN_SERVICE = 'cloud-tts-api-key';

export const DEFAULT_CLOUD_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_CLOUD_MODEL = 'gpt-4o-mini-tts';
export const DEFAULT_CLOUD_SPEED = 1;

interface PersistedSettings {
  baseUrl: string;
  model: string;
  customVoice: string;
  speed: number;
}

class CloudTtsSettings {
  baseUrl: string = DEFAULT_CLOUD_BASE_URL;
  model: string = DEFAULT_CLOUD_MODEL;
  /** Extra voice id offered next to the presets; '' means none. */
  customVoice: string = '';
  speed: number = DEFAULT_CLOUD_SPEED;
  /** In-memory copy of the Keychain secret; '' when unset. */
  apiKey: string = '';
  loaded: boolean = false;
  /** Last cloud synthesis error, shown in the setup sheet. */
  lastError: string | null = null;

  private loadPromise: Promise<void> | null = null;
  /**
   * Fields the user already changed this session. The async load must
   * not overwrite them with older persisted values (e.g. clearing the
   * API key before the Keychain read lands would resurrect it).
   */
  private touched = new Set<string>();

  constructor() {
    makeAutoObservable<CloudTtsSettings, 'loadPromise' | 'touched'>(this, {
      loadPromise: false,
      touched: false,
    });
  }

  /** True once a service address and an API key are both present. */
  get isConfigured(): boolean {
    return this.baseUrl.trim().length > 0 && this.apiKey.trim().length > 0;
  }

  /** Load persisted settings + the Keychain secret once. Idempotent. */
  load(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadInternal();
    }
    return this.loadPromise;
  }

  private async loadInternal(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
        runInAction(() => {
          if (
            !this.touched.has('baseUrl') &&
            typeof parsed.baseUrl === 'string' &&
            parsed.baseUrl.trim()
          ) {
            this.baseUrl = parsed.baseUrl;
          }
          if (
            !this.touched.has('model') &&
            typeof parsed.model === 'string' &&
            parsed.model.trim()
          ) {
            this.model = parsed.model;
          }
          if (
            !this.touched.has('customVoice') &&
            typeof parsed.customVoice === 'string'
          ) {
            this.customVoice = parsed.customVoice;
          }
          if (
            !this.touched.has('speed') &&
            typeof parsed.speed === 'number' &&
            parsed.speed >= 0.25 &&
            parsed.speed <= 4
          ) {
            this.speed = parsed.speed;
          }
        });
      }
    } catch (err) {
      console.warn('[cloud-tts] settings load failed:', err);
    }
    try {
      const credentials = await Keychain.getGenericPassword({
        service: KEYCHAIN_SERVICE,
      });
      if (credentials && !this.touched.has('apiKey')) {
        runInAction(() => {
          this.apiKey = credentials.password;
        });
      }
    } catch (err) {
      console.warn('[cloud-tts] api key load failed:', err);
    }
    runInAction(() => {
      this.loaded = true;
    });
  }

  private persist(): void {
    const data: PersistedSettings = {
      baseUrl: this.baseUrl,
      model: this.model,
      customVoice: this.customVoice,
      speed: this.speed,
    };
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data)).catch(err => {
      console.warn('[cloud-tts] settings save failed:', err);
    });
  }

  setBaseUrl(value: string): void {
    this.touched.add('baseUrl');
    this.baseUrl = value;
    this.persist();
  }

  setModel(value: string): void {
    this.touched.add('model');
    this.model = value;
    this.persist();
  }

  setCustomVoice(value: string): void {
    this.touched.add('customVoice');
    this.customVoice = value.trim();
    this.persist();
  }

  setSpeed(value: number): void {
    this.touched.add('speed');
    this.speed = Math.min(4, Math.max(0.25, value));
    this.persist();
  }

  /** Save the API key to the Keychain. Empty input clears it. */
  async setApiKey(value: string): Promise<boolean> {
    this.touched.add('apiKey');
    const trimmed = value.trim();
    try {
      if (trimmed) {
        await Keychain.setGenericPassword('cloud-tts', trimmed, {
          service: KEYCHAIN_SERVICE,
        });
      } else {
        await Keychain.resetGenericPassword({service: KEYCHAIN_SERVICE});
      }
    } catch (err) {
      console.warn('[cloud-tts] api key save failed:', err);
      return false;
    }
    runInAction(() => {
      this.apiKey = trimmed;
    });
    return true;
  }

  setLastError(message: string | null): void {
    this.lastError = message;
  }

  /** Test-only reset so suites don't leak state into each other. */
  _resetForTests(): void {
    this.baseUrl = DEFAULT_CLOUD_BASE_URL;
    this.model = DEFAULT_CLOUD_MODEL;
    this.customVoice = '';
    this.speed = DEFAULT_CLOUD_SPEED;
    this.apiKey = '';
    this.loaded = false;
    this.lastError = null;
    this.loadPromise = null;
    this.touched.clear();
  }
}

export const cloudTtsSettings = new CloudTtsSettings();
