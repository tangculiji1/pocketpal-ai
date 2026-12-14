import {
  _resetContextTrimNoticesForTests,
  estimateMessageTokens,
  estimateTextTokens,
  shouldNotifyContextTrim,
  trimHistoryForContext,
} from '../contextTrim';
import type {MessageType} from '../types';

const ASSISTANT_ID = 'assistant-1';
const user = {id: 'user-1'};
const assistant = {id: ASSISTANT_ID};

// CJK chars estimate at 1 token each, so sizes below are exact:
// a 96-char user text = 96 + 4 overhead = 100 tokens; an assistant turn
// with 92 chars of content = 92 + 4 message + 4 step overhead = 100.
// One round (user + assistant) is therefore exactly 200 tokens.
const userMsg = (id: string, chars = 96): MessageType.Text => ({
  author: user,
  createdAt: 0,
  id,
  text: '字'.repeat(chars),
  type: 'text',
});

const assistantTurn = (id: string, chars = 92): MessageType.AssistantTurn => ({
  author: assistant,
  createdAt: 0,
  id,
  type: 'assistant_turn',
  steps: [{content: '字'.repeat(chars)}],
});

const assistantText = (
  id: string,
  metadata?: Record<string, any>,
): MessageType.Text => ({
  author: assistant,
  createdAt: 0,
  id,
  text: '字'.repeat(96),
  type: 'text',
  metadata,
});

// Chronological rounds r0 (oldest) .. r{n-1} (newest), returned in the
// store's newest-first order.
const historyOfRounds = (n: number): MessageType.Any[] => {
  const chronological: MessageType.Any[] = [];
  for (let i = 0; i < n; i++) {
    chronological.push(userMsg(`u${i}`), assistantTurn(`a${i}`));
  }
  return chronological.reverse();
};

const ids = (messages: MessageType.Any[]) => messages.map(m => m.id);

const trim = (
  messages: MessageType.Any[],
  overrides: Partial<Parameters<typeof trimHistoryForContext>[0]> = {},
) =>
  trimHistoryForContext({
    messages,
    windowTokens: 4000,
    overheadTokens: 0,
    enabled: true,
    assistantId: ASSISTANT_ID,
    ...overrides,
  });

describe('estimateTextTokens', () => {
  it('counts CJK at roughly one token per character', () => {
    expect(estimateTextTokens('你好世界')).toBe(4);
    expect(estimateTextTokens('こんにちは')).toBe(5);
    expect(estimateTextTokens('안녕하세요')).toBe(5);
    expect(estimateTextTokens('字'.repeat(1000))).toBe(1000);
  });

  it('counts other text at roughly one token per four characters', () => {
    expect(estimateTextTokens('a'.repeat(400))).toBe(100);
    expect(estimateTextTokens('hello world, this is a test')).toBe(7);
  });

  it('mixes both rates and handles empty input', () => {
    expect(estimateTextTokens('你好' + 'a'.repeat(8))).toBe(4);
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens(undefined)).toBe(0);
    expect(estimateTextTokens(null)).toBe(0);
  });
});

describe('estimateMessageTokens', () => {
  it('adds per-image cost to text messages', () => {
    const msg = {...userMsg('u', 96), imageUris: ['a.jpg', 'b.jpg']};
    expect(estimateMessageTokens(msg)).toBe(100 + 2 * 512);
  });

  it('counts reasoning, tool calls and tool outcomes in a turn', () => {
    const turn: MessageType.AssistantTurn = {
      author: assistant,
      id: 'a',
      type: 'assistant_turn',
      steps: [
        {
          content: '字'.repeat(10),
          reasoningContent: '字'.repeat(20),
          toolCalls: [
            {
              id: 'c1',
              function: {name: '字'.repeat(5), arguments: '字'.repeat(30)},
            },
          ],
          toolOutcomes: [
            {
              callId: 'c1',
              toolName: 'x',
              result: {} as any,
              responseContent: '字'.repeat(40),
            },
          ],
        },
      ],
    };
    // 4 message + 4 step + 4 outcome overhead + 10+20+5+30+40 content.
    expect(estimateMessageTokens(turn)).toBe(117);
  });

  it('charges a flat cost for image messages', () => {
    const image: MessageType.Image = {
      author: user,
      id: 'i',
      type: 'image',
      name: 'x.jpg',
      size: 1,
      uri: 'file:///x.jpg',
    };
    expect(estimateMessageTokens(image)).toBe(516);
  });
});

describe('trimHistoryForContext', () => {
  it('does not trim below the trigger threshold', () => {
    const messages = historyOfRounds(5); // 1000 tokens in a 4000 window
    const result = trim(messages);
    expect(result.triggered).toBe(false);
    expect(result.droppedCount).toBe(0);
    expect(ids(result.keptMessages)).toEqual(ids(messages));
    expect(result.estimatedTotalTokens).toBe(1000);
  });

  it('returns history untouched when disabled, system rows included', () => {
    const messages = [
      ...historyOfRounds(30),
      assistantText('sys', {system: true}),
    ];
    const result = trim(messages, {enabled: false});
    expect(result.triggered).toBe(false);
    expect(result.droppedCount).toBe(0);
    expect(result.keptMessages).toBe(messages);
  });

  it('drops oldest whole rounds down to the ~60% waterline', () => {
    // 20 rounds * 200 = 4000 tokens; trigger at 4000 - 600, target 2400.
    const result = trim(historyOfRounds(20));
    expect(result.triggered).toBe(true);
    expect(result.droppedCount).toBe(16); // 8 whole rounds
    expect(result.estimatedHistoryTokens).toBe(2400);
    expect(result.estimatedTotalTokens).toBe(2400);
    // Kept: newest 12 rounds, still newest-first, starting (in
    // chronological order) with a user message so roles alternate.
    const keptIds = ids(result.keptMessages);
    expect(keptIds).toHaveLength(24);
    expect(keptIds[0]).toBe('a19');
    expect(keptIds[keptIds.length - 1]).toBe('u8');
    const chronological = [...result.keptMessages].reverse();
    chronological.forEach((msg, i) => {
      expect(msg.author.id).toBe(i % 2 === 0 ? user.id : ASSISTANT_ID);
    });
  });

  it('never drops the tavern greeting', () => {
    const greeting = assistantText('greeting', {tavernGreeting: true});
    const messages = [...historyOfRounds(20), greeting]; // greeting oldest
    const result = trim(messages);
    expect(result.triggered).toBe(true);
    expect(ids(result.keptMessages)).toContain('greeting');
    // 100 greeting + kept rounds must fit the 2400 budget: 9 rounds go.
    expect(result.droppedCount).toBe(18);
    expect(result.estimatedHistoryTokens).toBe(2300);
  });

  it('always protects the most recent 6 rounds', () => {
    // 8 rounds in a 1600 window: budget is 960, but 6 protected rounds
    // (1200) stay even though they exceed it.
    const result = trim(historyOfRounds(8), {windowTokens: 1600});
    expect(result.triggered).toBe(true);
    expect(result.droppedCount).toBe(4); // only the 2 unprotected rounds
    expect(ids(result.keptMessages)).toHaveLength(12);
    expect(result.estimatedHistoryTokens).toBe(1200);
  });

  it('protects more rounds when 40% of history spans more than 6', () => {
    // Overhead alone blows the budget, so everything droppable goes; the
    // 40% rule protects 8 of 20 uniform rounds, not just 6.
    const result = trim(historyOfRounds(20), {overheadTokens: 3000});
    expect(result.triggered).toBe(true);
    expect(result.droppedCount).toBe(24);
    expect(ids(result.keptMessages)).toHaveLength(16);
    expect(ids(result.keptMessages)).toContain('u12');
    expect(ids(result.keptMessages)).not.toContain('u11');
  });

  it('excludes system rows from sending without counting them as dropped', () => {
    const systemRow = assistantText('sys', {system: true});

    const calm = trim([systemRow, ...historyOfRounds(5)]);
    expect(calm.triggered).toBe(false);
    expect(calm.droppedCount).toBe(0);
    expect(ids(calm.keptMessages)).not.toContain('sys');

    const trimmed = trim([...historyOfRounds(20), systemRow]);
    expect(trimmed.triggered).toBe(true);
    expect(trimmed.droppedCount).toBe(16); // system row not counted
    expect(ids(trimmed.keptMessages)).not.toContain('sys');
  });

  it('sends a single overlong round as-is instead of trimming it away', () => {
    const messages = [assistantTurn('a0', 5000), userMsg('u0', 5000)];
    const result = trim(messages);
    expect(result.triggered).toBe(true);
    expect(result.droppedCount).toBe(0);
    expect(ids(result.keptMessages)).toEqual(['a0', 'u0']);
  });

  it('respects the window size parameter', () => {
    const messages = historyOfRounds(20); // 4000 tokens
    expect(trim(messages, {windowTokens: 32768}).triggered).toBe(false);
    expect(trim(messages, {windowTokens: 4000}).triggered).toBe(true);
  });

  it('counts overhead (system prompt + current turn) toward the trigger', () => {
    // 2000 history alone is calm in a 4000 window; +1500 overhead crosses
    // the 3400 trigger and the budget shrinks to 2400 - 1500 = 900, so
    // only the 6 protected rounds survive.
    const result = trim(historyOfRounds(10), {overheadTokens: 1500});
    expect(result.triggered).toBe(true);
    expect(result.droppedCount).toBe(8);
    expect(result.estimatedHistoryTokens).toBe(1200);
    expect(result.estimatedTotalTokens).toBe(2700);
  });

  it('drops a leading assistant-only segment as one round', () => {
    const chronological: MessageType.Any[] = [
      assistantText('lead1'),
      assistantText('lead2'),
    ];
    for (let i = 0; i < 19; i++) {
      chronological.push(userMsg(`u${i}`), assistantTurn(`a${i}`));
    }
    const result = trim(chronological.reverse());
    expect(result.triggered).toBe(true);
    expect(ids(result.keptMessages)).not.toContain('lead1');
    expect(ids(result.keptMessages)).not.toContain('lead2');
    const oldestKept = result.keptMessages[result.keptMessages.length - 1];
    expect(oldestKept.author.id).toBe(user.id);
  });
});

describe('shouldNotifyContextTrim', () => {
  beforeEach(() => {
    _resetContextTrimNoticesForTests();
  });

  it('notifies once per session until cleanup drops more', () => {
    expect(shouldNotifyContextTrim('s1', 0)).toBe(false);
    expect(shouldNotifyContextTrim('s1', 16)).toBe(true);
    // Same trim re-derived next turn: no repeat notice.
    expect(shouldNotifyContextTrim('s1', 16)).toBe(false);
    expect(shouldNotifyContextTrim('s1', 18)).toBe(true);
    expect(shouldNotifyContextTrim('s1', 18)).toBe(false);
  });

  it('tracks sessions independently', () => {
    expect(shouldNotifyContextTrim('s1', 16)).toBe(true);
    expect(shouldNotifyContextTrim('s2', 4)).toBe(true);
    expect(shouldNotifyContextTrim('s2', 4)).toBe(false);
    expect(shouldNotifyContextTrim('s1', 16)).toBe(false);
  });
});
