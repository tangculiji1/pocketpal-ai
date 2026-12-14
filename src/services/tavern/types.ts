/**
 * Tavern mode data types.
 *
 * Character cards follow the public chara_card_v2 / chara_card_v3 field
 * layout (and the older flat v1 layout). Cards are treated strictly as
 * data: script / extension payloads inside a card are never executed.
 */

export interface TavernWorldBookEntry {
  id: string;
  /** Display name / comment from the card. */
  name: string;
  keys: string[];
  secondaryKeys: string[];
  content: string;
  enabled: boolean;
  /** Always injected, keyword match not required. */
  constant: boolean;
  /** When true, secondary keys also gate the entry (see selectiveLogic). */
  selective: boolean;
  /**
   * Secondary-key logic, matching the card spec values:
   * 0 = AND ANY, 1 = NOT ALL, 2 = NOT ANY, 3 = AND ALL.
   */
  selectiveLogic: number;
  insertionOrder: number;
  priority: number;
  caseSensitive: boolean;
}

export type TavernCharacterSource = 'imported' | 'manual' | 'sample';

export interface TavernCharacter {
  id: string;
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  mesExample: string;
  systemPrompt: string;
  postHistoryInstructions: string;
  alternateGreetings: string[];
  creatorNotes: string;
  tags: string[];
  /** Avatar image filename inside the tavern avatars directory, if any. */
  avatarFile?: string;
  worldBook: TavernWorldBookEntry[];
  source: TavernCharacterSource;
  /** Card spec the character came from: 'v1' | 'v2' | 'v3' | 'manual'. */
  specVersion: string;
  createdAt: number;
  updatedAt: number;
}

export interface TavernPersona {
  name: string;
  description: string;
}

export const DEFAULT_TAVERN_PERSONA: TavernPersona = {
  name: 'User',
  description: '',
};

/** Roleplay sampling preset applied to tavern chats. */
export const TAVERN_COMPLETION_PRESET = {
  temperature: 0.85,
  top_p: 0.95,
  n_predict: 1024,
  penalty_repeat: 1.05,
  penalty_last_n: 256,
  enable_thinking: false,
  reasoning: {enabled: false},
} as const;

export const TAVERN_RECOMMENDED_MODEL = 'Qwen3.5-4B-Uncensored-GGUF';
export const TAVERN_RECOMMENDED_MODEL_FILE =
  'Qwen3.5-4B-Uncensored-Q5_K_M.gguf';
