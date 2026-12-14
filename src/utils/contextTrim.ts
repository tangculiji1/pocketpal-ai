import type {MessageType} from './types';

/**
 * Context auto-cleanup: when the estimated prompt approaches the context
 * window, drop the oldest whole conversation rounds from what is SENT to
 * the model. Stored/displayed history is never touched — trimming happens
 * only while assembling one completion request, so the next turn re-derives
 * the same trim from the full history.
 *
 * Pure module: no store, no React, no native deps. Token counts are rough
 * estimates (there is no pre-send tokenizer on every engine path) and are
 * deliberately biased high so cleanup fires before the window overflows.
 */

// Flat per-message framing cost (role markers, separators, template glue).
export const MESSAGE_OVERHEAD_TOKENS = 4;
// Flat per-image cost. Vision encoders vary widely; 512 is a middle-ground
// overestimate for the small local models this mainly protects.
export const IMAGE_TOKENS = 512;
// Cleanup fires once the estimate leaves less than this much headroom.
export const TRIGGER_HEADROOM_RATIO = 0.15;
export const TRIGGER_HEADROOM_MIN_TOKENS = 512;
// Cleanup drops old rounds until the estimate is back near this fill level,
// so it does not re-fire on every following turn.
export const TARGET_FILL_RATIO = 0.6;
// The most recent rounds are never dropped: at least this many rounds, or
// however many recent rounds cover this share of the history estimate,
// whichever keeps more.
export const MIN_PROTECTED_ROUNDS = 6;
export const PROTECTED_HISTORY_RATIO = 0.4;
// Window assumed when the engine does not report one (generic remote /
// Responses gateways). Surfaced in the setting description.
export const UNKNOWN_WINDOW_TOKENS = 32768;

// Han, Hiragana, Katakana, Hangul (syllables + jamo), CJK ext. planes and
// compatibility ideographs. These tokenize at roughly one token per
// character in the tokenizers we ship against; everything else averages
// roughly four characters per token.
function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) || // Hangul jamo
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
    (cp >= 0x3400 && cp <= 0x4dbf) || // Han ext. A
    (cp >= 0x4e00 && cp <= 0x9fff) || // Han
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // Compatibility ideographs
    (cp >= 0x20000 && cp <= 0x2fa1f) // Han ext. B+ / compat supplement
  );
}

export function estimateTextTokens(text: string | undefined | null): number {
  if (!text) {
    return 0;
  }
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (isCjkCodePoint(ch.codePointAt(0) ?? 0)) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk + other / 4);
}

function estimateUnknownTokens(value: unknown): number {
  if (typeof value === 'string') {
    return estimateTextTokens(value);
  }
  if (value == null) {
    return 0;
  }
  try {
    return estimateTextTokens(JSON.stringify(value));
  } catch {
    return 0;
  }
}

export function estimateMessageTokens(msg: MessageType.Any): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS;
  switch (msg.type) {
    case 'text': {
      tokens += estimateTextTokens(msg.text);
      tokens += (msg.imageUris?.length ?? 0) * IMAGE_TOKENS;
      break;
    }
    case 'assistant_turn': {
      for (const step of msg.steps ?? []) {
        // Each step becomes one assistant API message, each tool outcome
        // one tool API message; both carry their own framing.
        tokens += MESSAGE_OVERHEAD_TOKENS;
        tokens += estimateTextTokens(step.content);
        tokens += estimateTextTokens(step.reasoningContent);
        for (const call of step.toolCalls ?? []) {
          tokens += estimateTextTokens(call.function?.name);
          tokens += estimateUnknownTokens(call.function?.arguments);
        }
        for (const outcome of step.toolOutcomes ?? []) {
          tokens += MESSAGE_OVERHEAD_TOKENS;
          tokens += estimateTextTokens(outcome.responseContent);
        }
      }
      break;
    }
    case 'image': {
      tokens += IMAGE_TOKENS;
      break;
    }
    case 'file': {
      tokens += estimateTextTokens(msg.name);
      tokens += estimateTextTokens(msg.mimeType);
      break;
    }
    case 'custom':
    case 'unsupported': {
      const text = (msg as {text?: unknown}).text;
      tokens +=
        typeof text === 'string'
          ? estimateTextTokens(text)
          : estimateUnknownTokens(msg.metadata);
      break;
    }
  }
  return tokens;
}

export interface TrimHistoryInput {
  /** History messages, newest first (the store's order). */
  messages: MessageType.Any[];
  /** Context window in tokens (caller substitutes UNKNOWN_WINDOW_TOKENS). */
  windowTokens: number;
  /** Estimated tokens for everything that is not history: system prompt,
   * talent fragments, the current user turn, etc. */
  overheadTokens: number;
  enabled: boolean;
  /** Author id that marks assistant messages (see utils/chat assistantId).
   * AssistantTurn rows count as assistant regardless. */
  assistantId?: string;
}

export interface TrimHistoryResult {
  /** Messages to send, still newest first. */
  keptMessages: MessageType.Any[];
  /** History messages dropped by cleanup. Excluded system rows do not
   * count — they are app notices, not conversation. */
  droppedCount: number;
  /** True when the estimate crossed the trigger threshold, even if the
   * protected recent rounds left nothing droppable. */
  triggered: boolean;
  /** Post-trim estimate of the kept history. */
  estimatedHistoryTokens: number;
  /** Post-trim estimate of history + overhead. */
  estimatedTotalTokens: number;
}

// Trimming only affects what is sent, so every later turn re-trims the
// same old rounds. Remember the largest droppedCount already surfaced per
// session and only notify again when cleanup eats further into history.
// In-memory only: after a restart the first trim notifies once more.
const lastNotifiedDroppedBySession = new Map<string, number>();

export function shouldNotifyContextTrim(
  sessionId: string,
  droppedCount: number,
): boolean {
  if (droppedCount <= 0) {
    return false;
  }
  if (droppedCount <= (lastNotifiedDroppedBySession.get(sessionId) ?? 0)) {
    return false;
  }
  lastNotifiedDroppedBySession.set(sessionId, droppedCount);
  return true;
}

export function _resetContextTrimNoticesForTests(): void {
  lastNotifiedDroppedBySession.clear();
}

function isSystemRow(msg: MessageType.Any): boolean {
  return msg.metadata?.system === true;
}

function isTavernGreeting(msg: MessageType.Any): boolean {
  return msg.metadata?.tavernGreeting === true;
}

function isAssistantMessage(
  msg: MessageType.Any,
  assistantId: string | undefined,
): boolean {
  return (
    msg.type === 'assistant_turn' ||
    (assistantId !== undefined && msg.author?.id === assistantId)
  );
}

interface Round {
  messages: MessageType.Any[]; // chronological
  tokens: number;
}

/**
 * Trim history for one completion request.
 *
 * Disabled: history returned untouched (system rows included, exactly as
 * before this feature).
 *
 * Enabled: `metadata.system` rows (app notices that would otherwise be
 * replayed as assistant text) are always excluded from what is sent. When
 * the total estimate crosses the trigger threshold, oldest whole rounds —
 * a user message plus the assistant messages that follow it — are dropped
 * until the estimate falls to ~60% of the window. Tavern greetings and
 * the protected recent rounds are never dropped; if nothing outside the
 * protected zone can go, history is sent as-is and the existing
 * context-full handling deals with the overflow.
 */
export function trimHistoryForContext(
  input: TrimHistoryInput,
): TrimHistoryResult {
  const {messages, windowTokens, overheadTokens, enabled, assistantId} = input;

  if (!enabled || windowTokens <= 0) {
    const estimatedHistoryTokens = messages.reduce(
      (sum, msg) => sum + estimateMessageTokens(msg),
      0,
    );
    return {
      keptMessages: messages,
      droppedCount: 0,
      triggered: false,
      estimatedHistoryTokens,
      estimatedTotalTokens: estimatedHistoryTokens + overheadTokens,
    };
  }

  // System rows are notices, not conversation: never sent while cleanup is
  // on, never counted as dropped, never part of a round.
  const sendable = messages.filter(msg => !isSystemRow(msg));
  const tokensByMessage = new Map<MessageType.Any, number>(
    sendable.map(msg => [msg, estimateMessageTokens(msg)]),
  );
  const historyTokens = sendable.reduce(
    (sum, msg) => sum + (tokensByMessage.get(msg) ?? 0),
    0,
  );
  const totalTokens = historyTokens + overheadTokens;

  const headroom = Math.max(
    TRIGGER_HEADROOM_RATIO * windowTokens,
    TRIGGER_HEADROOM_MIN_TOKENS,
  );
  if (totalTokens <= windowTokens - headroom) {
    return {
      keptMessages: sendable,
      droppedCount: 0,
      triggered: false,
      estimatedHistoryTokens: historyTokens,
      estimatedTotalTokens: totalTokens,
    };
  }

  // Triggered. Greetings are pinned outside the rounds; everything else is
  // grouped chronologically into rounds so dropping never splits a user
  // turn from its replies (or a tool call from its outcome — those live
  // inside one AssistantTurn row).
  const greetings = sendable.filter(isTavernGreeting);
  const greetingTokens = greetings.reduce(
    (sum, msg) => sum + (tokensByMessage.get(msg) ?? 0),
    0,
  );

  const chronological = sendable
    .filter(msg => !isTavernGreeting(msg))
    .slice()
    .reverse();
  const rounds: Round[] = [];
  for (const msg of chronological) {
    const startsRound =
      !isAssistantMessage(msg, assistantId) || rounds.length === 0;
    if (startsRound) {
      rounds.push({messages: [msg], tokens: 0});
    } else {
      rounds[rounds.length - 1].messages.push(msg);
    }
    rounds[rounds.length - 1].tokens += tokensByMessage.get(msg) ?? 0;
  }

  // Protected zone: the recent rounds covering at least
  // PROTECTED_HISTORY_RATIO of the history estimate, and never fewer than
  // MIN_PROTECTED_ROUNDS rounds.
  let protectedRounds = 0;
  let protectedTokens = 0;
  const protectedTarget = PROTECTED_HISTORY_RATIO * historyTokens;
  while (
    protectedRounds < rounds.length &&
    (protectedRounds < MIN_PROTECTED_ROUNDS ||
      protectedTokens < protectedTarget)
  ) {
    protectedRounds += 1;
    protectedTokens += rounds[rounds.length - protectedRounds].tokens;
  }

  const historyBudget = TARGET_FILL_RATIO * windowTokens - overheadTokens;
  let keptRoundTokens = rounds.reduce((sum, round) => sum + round.tokens, 0);
  let droppedRounds = 0;
  const droppableRounds = rounds.length - protectedRounds;
  while (
    droppedRounds < droppableRounds &&
    greetingTokens + keptRoundTokens > historyBudget
  ) {
    keptRoundTokens -= rounds[droppedRounds].tokens;
    droppedRounds += 1;
  }

  const dropped = new Set<MessageType.Any>();
  for (let i = 0; i < droppedRounds; i++) {
    for (const msg of rounds[i].messages) {
      dropped.add(msg);
    }
  }
  const keptMessages = sendable.filter(msg => !dropped.has(msg));
  const estimatedHistoryTokens = greetingTokens + keptRoundTokens;

  return {
    keptMessages,
    droppedCount: dropped.size,
    triggered: true,
    estimatedHistoryTokens,
    estimatedTotalTokens: estimatedHistoryTokens + overheadTokens,
  };
}
