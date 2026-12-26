import {NativeEventEmitter, NativeModules, Platform} from 'react-native';

export const SD_MODEL_URL =
  'https://huggingface.co/darkmaniac7/TokForge-DreamShaper-8-CoreML-6bit/resolve/main/DreamShaper-8_palettized_split_einsum_v2_compiled.zip?download=true';
export const SD_MODEL_NAME = 'DreamShaper 8 (Core ML 6-bit, ~916 MB)';

const native = NativeModules.LocalImageGenModule as
  | {
      modelStatus(): Promise<{
        ready: boolean;
        sizeBytes: number;
        path: string;
        partialBytes?: number;
        totalBytes?: number;
      }>;
      downloadModel(url: string): Promise<{ready: boolean}>;
      deleteModel(): Promise<boolean>;
      generate(
        prompt: string,
        negativePrompt: string,
        referencePath: string | null,
        strength: number,
        steps: number,
      ): Promise<{
        uri: string;
        path: string;
        width: number;
        height: number;
        size: number;
      }>;
    }
  | undefined;

export const imageGenAvailable = Platform.OS === 'ios' && !!native;

export const SD_MODEL_TOTAL_BYTES = 916258175;
export type SdDownloadProgress = {downloadedBytes: number; totalBytes: number};

export async function sdModelStatus() {
  if (!native) {
    return {
      ready: false,
      sizeBytes: 0,
      path: '',
      partialBytes: 0,
      totalBytes: SD_MODEL_TOTAL_BYTES,
    };
  }
  return native.modelStatus();
}
export async function downloadSdModel(
  onProgress?: (p: SdDownloadProgress) => void,
) {
  if (!native) throw new Error('Local image generation is iOS-only');
  const sub = onProgress
    ? new NativeEventEmitter(native as any).addListener(
        'LocalImageGenDownloadProgress',
        onProgress,
      )
    : null;
  try {
    return await native.downloadModel(SD_MODEL_URL);
  } finally {
    sub?.remove();
  }
}
export async function deleteSdModel() {
  if (!native) return false;
  return native.deleteModel();
}
export async function generateLocalImage(opts: {
  prompt: string;
  negativePrompt?: string;
  referencePath?: string | null;
  strength?: number;
  steps?: number;
}) {
  if (!native) throw new Error('Local image generation is iOS-only');
  return native.generate(
    opts.prompt,
    opts.negativePrompt ?? 'blurry, deformed, extra fingers, watermark, text',
    opts.referencePath ?? null,
    opts.strength ?? 0.45,
    opts.steps ?? 20,
  );
}
