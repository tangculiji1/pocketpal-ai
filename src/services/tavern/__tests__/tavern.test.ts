import {Buffer} from 'buffer';

import {
  extractPngCardJson,
  parseCharacterCardJson,
  parseCharacterCardObject,
  parsePngCharacterCard,
  TavernCardError,
} from '../cardParser';
import {
  buildTavernPostHistory,
  buildTavernSystemPrompt,
  selectWorldBookEntries,
  substitutePlaceholders,
  tavernGreetings,
} from '../prompt';
import {sampleCharacter} from '../sampleCharacter';
import type {TavernWorldBookEntry} from '../types';

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([
    length,
    Buffer.from(type, 'ascii'),
    data,
    Buffer.alloc(4), // CRC placeholder; parser does not verify it
  ]);
}

function makePng(chunks: Array<[string, Buffer]>): Uint8Array {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  return new Uint8Array(
    Buffer.concat([
      signature,
      ...chunks.map(([type, data]) => pngChunk(type, data)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

function textChunk(keyword: string, payload: string): Buffer {
  return Buffer.concat([
    Buffer.from(keyword, 'latin1'),
    Buffer.from([0]),
    Buffer.from(payload, 'latin1'),
  ]);
}

const v2Card = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: 'Mira',
    description: '{{char}} runs a lighthouse.',
    personality: 'Calm',
    scenario: 'A stormy night',
    first_mes: 'Welcome, {{user}}.',
    mes_example: '<START>\n{{user}}: Hi\n{{char}}: Hello',
    system_prompt: 'Stay in character.',
    post_history_instructions: 'Keep replies short.',
    alternate_greetings: ['Alt one', 'Alt two'],
    creator_notes: 'Notes',
    tags: ['fantasy'],
    extensions: {regex_scripts: [{script: 'evil()'}]},
    character_book: {
      entries: [
        {
          keys: ['lighthouse', 'storm'],
          secondary_keys: ['night'],
          content: 'The lighthouse lamp never goes out.',
          enabled: true,
          constant: false,
          selective: true,
          insertion_order: 2,
          comment: 'Lamp',
        },
        {
          keys: [],
          content: 'The sea is always audible.',
          constant: true,
          insertion_order: 1,
        },
        {
          keys: ['secret'],
          content: 'Disabled entry',
          enabled: false,
        },
      ],
    },
  },
};

describe('character card parsing', () => {
  it('parses a v2 JSON card with world book', () => {
    const {character} = parseCharacterCardObject(v2Card);
    expect(character.name).toBe('Mira');
    expect(character.specVersion).toBe('v2');
    expect(character.alternateGreetings).toEqual(['Alt one', 'Alt two']);
    expect(character.worldBook).toHaveLength(3);
    expect(character.worldBook[0].secondaryKeys).toEqual(['night']);
    expect(character.worldBook[0].selective).toBe(true);
    expect(character.worldBook[1].constant).toBe(true);
    expect(character.worldBook[2].enabled).toBe(false);
    // Script payloads from the card are dropped, never stored.
    expect(JSON.stringify(character)).not.toContain('evil');
  });

  it('parses a flat v1 card', () => {
    const {character} = parseCharacterCardObject({
      name: 'Old',
      description: 'desc',
      first_mes: 'hi',
      creatorcomment: 'made by someone',
    });
    expect(character.specVersion).toBe('v1');
    expect(character.creatorNotes).toBe('made by someone');
  });

  it('parses PNG chara chunk and prefers ccv3 over chara', () => {
    const v3 = {
      spec: 'chara_card_v3',
      data: {...v2Card.data, name: 'Mira V3'},
    };
    const png = makePng([
      [
        'tEXt',
        textChunk(
          'chara',
          Buffer.from(JSON.stringify(v2Card)).toString('base64'),
        ),
      ],
      [
        'tEXt',
        textChunk('ccv3', Buffer.from(JSON.stringify(v3)).toString('base64')),
      ],
    ]);
    const {character} = parsePngCharacterCard(png);
    expect(character.name).toBe('Mira V3');
    expect(character.specVersion).toBe('v3');
  });

  it('parses an iTXt card chunk', () => {
    const base64 = Buffer.from(JSON.stringify(v2Card)).toString('base64');
    const itxt = Buffer.concat([
      Buffer.from('chara', 'latin1'),
      Buffer.from([0, 0, 0]),
      Buffer.from([0]),
      Buffer.from([0]),
      Buffer.from(base64, 'utf8'),
    ]);
    const json = extractPngCardJson(makePng([['iTXt', itxt]]));
    expect(JSON.parse(json).data.name).toBe('Mira');
  });

  it('rejects PNGs without a card and invalid JSON', () => {
    expect(() => parsePngCharacterCard(makePng([]))).toThrow(TavernCardError);
    expect(() => parseCharacterCardJson('{nope')).toThrow(TavernCardError);
    expect(() => parseCharacterCardObject({description: 'no name'})).toThrow(
      TavernCardError,
    );
    expect(() => parsePngCharacterCard(new Uint8Array([1, 2, 3]))).toThrow(
      TavernCardError,
    );
  });

  it('round-trips a JSON card string', () => {
    const {character} = parseCharacterCardJson(JSON.stringify(v2Card));
    expect(character.firstMes).toBe('Welcome, {{user}}.');
  });
});

function entry(overrides: Partial<TavernWorldBookEntry>): TavernWorldBookEntry {
  return {
    id: overrides.id ?? 'e1',
    name: '',
    keys: [],
    secondaryKeys: [],
    content: 'content',
    enabled: true,
    constant: false,
    selective: false,
    selectiveLogic: 0,
    insertionOrder: 0,
    priority: 0,
    caseSensitive: false,
    ...overrides,
  };
}

describe('world book selection', () => {
  it('triggers on keywords, keeps constants, skips disabled', () => {
    const entries = [
      entry({id: 'kw', keys: ['dragon']}),
      entry({id: 'const', constant: true, insertionOrder: 1}),
      entry({id: 'off', keys: ['dragon'], enabled: false}),
      entry({id: 'miss', keys: ['castle']}),
    ];
    const selected = selectWorldBookEntries(entries, ['a DRAGON appears']);
    expect(selected.map(e => e.id)).toEqual(['kw', 'const']);
  });

  it('applies selective secondary-key logic', () => {
    const base = {
      keys: ['storm'],
      secondaryKeys: ['night', 'rain'],
      selective: true,
    };
    const andAny = entry({id: 'andAny', ...base, selectiveLogic: 0});
    const andAll = entry({id: 'andAll', ...base, selectiveLogic: 3});
    const notAny = entry({id: 'notAny', ...base, selectiveLogic: 2});
    const selected = selectWorldBookEntries(
      [andAny, andAll, notAny],
      ['storm at night'],
    );
    expect(selected.map(e => e.id)).toEqual(['andAny']);
  });

  it('supports regex keys and respects the budget in insertion order', () => {
    const entries = [
      entry({
        id: 'b',
        keys: ['/dragons?/i'],
        content: 'x'.repeat(50),
        insertionOrder: 2,
      }),
      entry({
        id: 'a',
        keys: ['dragon'],
        content: 'y'.repeat(50),
        insertionOrder: 1,
      }),
    ];
    const selected = selectWorldBookEntries(entries, ['dragon'], 60);
    expect(selected.map(e => e.id)).toEqual(['a']);
  });

  it('only scans the most recent messages', () => {
    const entries = [entry({id: 'kw', keys: ['dragon']})];
    const texts = ['dragon', ...Array.from({length: 12}, () => 'filler')];
    expect(selectWorldBookEntries(entries, texts)).toEqual([]);
  });
});

describe('prompt assembly', () => {
  const character = {
    ...sampleCharacter(0),
    name: 'Mira',
    systemPrompt: 'You are {{char}}.',
    description: '{{char}} keeps the light for {{user}}.',
    personality: 'Calm',
    scenario: 'Storm',
    mesExample: '{{user}}: hi\n{{char}}: hello',
    postHistoryInstructions: 'Answer as {{char}} to <USER>.',
    firstMes: 'Welcome, {{user}}.',
    alternateGreetings: ['Alt for <USER>'],
    worldBook: [
      entry({id: 'w', keys: ['storm'], content: 'The storm rages, {{user}}.'}),
    ],
  };
  const persona = {name: 'Alex', description: 'A sailor.'};

  it('substitutes placeholders', () => {
    expect(
      substitutePlaceholders('{{char}} & {{ USER }} & <BOT>', {
        user: 'Alex',
        char: 'Mira',
      }),
    ).toBe('Mira & Alex & Mira');
  });

  it('builds an ordered system prompt with triggered world info', () => {
    const prompt = buildTavernSystemPrompt({
      character,
      persona,
      recentTexts: ['the storm is here'],
    });
    expect(prompt).toContain('You are Mira.');
    expect(prompt).toContain('Mira keeps the light for Alex.');
    expect(prompt).toContain('Alex: A sailor.');
    expect(prompt).toContain('The storm rages, Alex.');
    expect(prompt.indexOf('You are Mira.')).toBeLessThan(
      prompt.indexOf('[World info]'),
    );
    expect(prompt).not.toContain('{{');
  });

  it('omits untriggered world info', () => {
    const prompt = buildTavernSystemPrompt({
      character,
      persona,
      recentTexts: ['calm seas'],
    });
    expect(prompt).not.toContain('The storm rages');
  });

  it('builds post-history instructions and greetings', () => {
    expect(buildTavernPostHistory({character, persona})).toBe(
      'Answer as Mira to Alex.',
    );
    expect(tavernGreetings(character, persona)).toEqual([
      'Welcome, Alex.',
      'Alt for Alex',
    ]);
  });
});
