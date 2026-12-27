import { NativeEventEmitter, NativeModules, Platform } from "react-native";

export const SD_MODEL_URL =
  "https://huggingface.co/darkmaniac7/TokForge-DreamShaper-8-CoreML-6bit/resolve/main/DreamShaper-8_palettized_split_einsum_v2_compiled.zip?download=true";
export const SD_MODEL_NAME = "生图模型 DreamShaper 8（约 916 MB）";

const native = NativeModules.LocalImageGenModule as
  | {
      modelStatus(): Promise<{
        ready: boolean;
        sizeBytes: number;
        path: string;
        partialBytes?: number;
        totalBytes?: number;
      }>;
      downloadModel(url: string): Promise<{ ready: boolean }>;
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

// The SD model only understands English prompts. Chinese input is mapped
// locally through this dictionary (longest phrases first) before it is fed
// to the model, so the user can type Chinese in the UI. Unmapped Chinese
// characters are dropped rather than sent to CLIP as noise; English words
// the user typed are kept as-is.
const ZH_EN: Record<string, string> = {
  // 人物
  美丽的年轻姑娘: "beautiful young woman",
  年轻姑娘: "young woman",
  漂亮姑娘: "beautiful girl",
  姑娘: "young woman",
  女孩: "girl",
  女人: "woman",
  女生: "young woman",
  美女: "beautiful woman",
  帅哥: "handsome man",
  男人: "man",
  男孩: "boy",
  情侣: "a couple",
  新娘: "bride",
  新郎: "groom",
  // 头发/脸
  黑色长发: "long black hair",
  长发: "long hair",
  短发: "short hair",
  卷发: "curly hair",
  直发: "straight hair",
  马尾: "ponytail",
  双马尾: "twin tails",
  刘海: "bangs",
  碎刘海: "wispy bangs",
  淡妆: "light natural makeup",
  清纯: "pure and innocent look",
  素颜: "no makeup, natural face",
  微笑: "gentle smile",
  笑容: "smiling",
  大眼睛: "big round eyes",
  皮肤白皙: "fair skin",
  白皙: "fair skin",
  圆脸: "round face",
  // 衣服
  粉色毛衣裙: "pink sweater dress",
  毛衣裙: "sweater dress",
  粉色连衣裙: "pink dress",
  白色连衣裙: "white dress",
  连衣裙: "dress",
  裙子: "dress",
  短裙: "short skirt",
  长裙: "long dress",
  白丝袜: "white stockings",
  黑丝袜: "black stockings",
  丝袜: "stockings",
  婚纱: "wedding dress",
  旗袍: "cheongsam qipao dress",
  汉服: "hanfu traditional Chinese dress",
  校服: "school uniform",
  制服: "uniform",
  睡裙: "nightgown",
  睡衣: "pajamas",
  泳装: "swimsuit",
  比基尼: "bikini",
  露肩: "off-shoulder",
  吊带裙: "spaghetti strap dress",
  针织开衫: "knit cardigan",
  毛衣: "sweater",
  衬衫: "shirt",
  牛仔裤: "jeans",
  高跟鞋: "high heels",
  // 动作/姿势
  抱着玫瑰: "holding roses",
  抱着花: "holding flowers",
  抱玫瑰: "holding roses",
  拿着伞: "holding an umbrella",
  站着: "standing",
  坐着: "sitting",
  躺着: "lying down",
  回头看: "looking back over shoulder",
  看着镜头: "looking at camera",
  全身照: "full body shot",
  全身: "full body",
  半身照: "upper body shot",
  半身: "upper body",
  特写: "close-up portrait",
  长腿: "long legs",
  // 场景
  卧室: "cozy bedroom",
  客厅: "living room",
  咖啡馆: "cafe",
  咖啡店: "cafe",
  海边: "seaside beach",
  海滩: "beach",
  花海: "sea of flowers",
  樱花: "cherry blossoms",
  玫瑰: "roses",
  花园: "garden",
  公园: "park",
  街道: "street",
  夜市: "night market",
  雪地: "snowy field",
  下雪: "snowing",
  雨天: "rainy day",
  窗边: "by the window",
  阳台: "balcony",
  厨房: "kitchen",
  教室: "classroom",
  图书馆: "library",
  森林: "forest",
  山上: "mountains",
  日落: "sunset",
  夜晚: "at night",
  清晨: "early morning",
  // 光线/风格
  阳光: "warm sunlight",
  柔光: "soft light",
  暖光: "warm lighting",
  逆光: "backlit",
  写实照片: "photorealistic photo",
  写实: "photorealistic",
  真人照片: "realistic photo",
  照片: "photo",
  动漫风: "anime style",
  动漫: "anime style",
  油画: "oil painting",
  水彩: "watercolor painting",
  高清: "highly detailed, sharp focus",
  精致: "delicate, detailed",
  可爱: "cute",
  温柔: "gentle and warm",
  性感: "sexy",
  优雅: "elegant",
  甜美: "sweet",
  梦幻: "dreamy",
  浪漫: "romantic",
  // 杂项
  猫: "cat",
  狗: "dog",
  蛋糕: "cake",
  草莓: "strawberries",
  咖啡: "coffee",
  书: "book",
  吉他: "guitar",
  汽车: "car",
  红色: "red",
  粉色: "pink",
  白色: "white",
  黑色: "black",
  蓝色: "blue",
  绿色: "green",
  黄色: "yellow",
  紫色: "purple",
  穿着: "wearing",
  穿: "wearing",
  和: "and",
  的: "",
  在: "in",
  一个: "a",
  一位: "a",
};

export function translatePromptToEnglish(prompt: string): string {
  if (!/[\u4e00-\u9fff]/.test(prompt)) return prompt;
  let rest = prompt;
  const parts: string[] = [];
  const keys = Object.keys(ZH_EN).sort((a, b) => b.length - a.length);
  // Greedy longest-match scan so 粉色毛衣裙 wins over 粉色/毛衣裙.
  let buffer = "";
  const flushBuffer = () => {
    const kept = buffer
      .replace(/[\u4e00-\u9fff]/g, " ")
      .replace(/[,，、;；。\s]+/g, " ")
      .trim();
    if (kept) parts.push(kept);
    buffer = "";
  };
  while (rest.length > 0) {
    const key = keys.find((k) => rest.startsWith(k));
    if (key) {
      flushBuffer();
      if (ZH_EN[key]) parts.push(ZH_EN[key]);
      rest = rest.slice(key.length);
    } else {
      buffer += rest[0];
      rest = rest.slice(1);
    }
  }
  flushBuffer();
  const english = parts.join(", ").replace(/\s+,/g, ",").trim();
  return english
    ? `${english}, photorealistic, highly detailed`
    : "beautiful young woman, photorealistic, highly detailed";
}

export const imageGenAvailable = Platform.OS === "ios" && !!native;

export const SD_MODEL_TOTAL_BYTES = 916258175;
export type SdDownloadProgress = {
  downloadedBytes: number;
  totalBytes: number;
};

export async function sdModelStatus() {
  if (!native) {
    return {
      ready: false,
      sizeBytes: 0,
      path: "",
      partialBytes: 0,
      totalBytes: SD_MODEL_TOTAL_BYTES,
    };
  }
  return native.modelStatus();
}
export async function downloadSdModel(
  onProgress?: (p: SdDownloadProgress) => void,
) {
  if (!native) throw new Error("本地生图只能在 iPhone 上用");
  const sub = onProgress
    ? new NativeEventEmitter(native as any).addListener(
        "LocalImageGenDownloadProgress",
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
  if (!native) throw new Error("本地生图只能在 iPhone 上用");
  return native.generate(
    translatePromptToEnglish(opts.prompt),
    opts.negativePrompt ?? "blurry, deformed, extra fingers, watermark, text",
    opts.referencePath ?? null,
    opts.strength ?? 0.45,
    opts.steps ?? 20,
  );
}
