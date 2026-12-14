import {Buffer} from 'buffer';

import type {TavernCharacter, TavernWorldBookEntry} from './types';

/**
 * Character-card parsing, implemented from the public card format spec
 * (flat v1 fields, chara_card_v2, chara_card_v3). A card is data only:
 * unknown fields — including any script/extension payloads — are dropped,
 * never executed or stored.
 */

export const MAX_CARD_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_CARD_JSON_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 200_000;
const MAX_WORLD_BOOK_ENTRIES = 500;
const MAX_KEYS_PER_ENTRY = 100;
const MAX_ALTERNATE_GREETINGS = 50;

export class TavernCardError extends Error {
  code: 'invalid' | 'tooLarge' | 'unsupported';
  constructor(code: TavernCardError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

type RecordLike = Record<string, any>;

function isRecord(value: unknown): value is RecordLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/\0/g, '').slice(0, MAX_TEXT_CHARS);
}

function asTextArray(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.replace(/\0/g, '').slice(0, MAX_TEXT_CHARS))
    .slice(0, limit);
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseWorldBookEntry(
  raw: unknown,
  index: number,
): TavernWorldBookEntry | null {
  if (!isRecord(raw)) {
    return null;
  }
  const content = asText(raw.content);
  const keys = asTextArray(raw.keys ?? raw.key, MAX_KEYS_PER_ENTRY).filter(
    key => key.trim().length > 0,
  );
  const constant = raw.constant === true;
  if (!content.trim() || (!constant && keys.length === 0)) {
    return null;
  }
  const enabled =
    raw.enabled !== undefined ? raw.enabled !== false : raw.disable !== true;
  return {
    id: `wb-${index}-${Math.abs(hashCode(content + keys.join(',')))}`,
    name: asText(raw.name ?? raw.comment).slice(0, 200),
    keys,
    secondaryKeys: asTextArray(
      raw.secondary_keys ?? raw.secondaryKeys,
      MAX_KEYS_PER_ENTRY,
    ).filter(key => key.trim().length > 0),
    content,
    enabled,
    constant,
    selective: raw.selective === true,
    selectiveLogic: asNumber(
      raw.selectiveLogic ?? raw.extensions?.selectiveLogic,
      0,
    ),
    insertionOrder: asNumber(raw.insertion_order ?? raw.order, index),
    priority: asNumber(raw.priority, 0),
    caseSensitive:
      raw.case_sensitive === true || raw.extensions?.case_sensitive === true,
  };
}

function hashCode(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) % 2147483647;
  }
  return hash;
}

function parseWorldBook(rawBook: unknown): TavernWorldBookEntry[] {
  if (!isRecord(rawBook) || !Array.isArray(rawBook.entries)) {
    return [];
  }
  return rawBook.entries
    .slice(0, MAX_WORLD_BOOK_ENTRIES)
    .map((entry, index) => parseWorldBookEntry(entry, index))
    .filter((entry): entry is TavernWorldBookEntry => entry !== null);
}

export interface ParsedCharacterCard {
  character: Omit<
    TavernCharacter,
    'id' | 'avatarFile' | 'createdAt' | 'updatedAt'
  >;
}

/**
 * Parse a decoded card object (v1 flat, or v2/v3 with spec/data wrapper).
 */
export function parseCharacterCardObject(raw: unknown): ParsedCharacterCard {
  if (!isRecord(raw)) {
    throw new TavernCardError('invalid', 'Character card is not an object');
  }

  let data: RecordLike = raw;
  let specVersion = 'v1';
  if (isRecord(raw.data) && typeof raw.spec === 'string') {
    data = raw.data;
    specVersion = raw.spec.includes('v3') ? 'v3' : 'v2';
  } else if (isRecord(raw.data) && typeof raw.data.name === 'string') {
    data = raw.data;
    specVersion = 'v2';
  }

  const name = asText(data.name).trim();
  if (!name) {
    throw new TavernCardError('invalid', 'Character card has no name');
  }

  return {
    character: {
      name: name.slice(0, 200),
      description: asText(data.description),
      personality: asText(data.personality),
      scenario: asText(data.scenario),
      firstMes: asText(data.first_mes),
      mesExample: asText(data.mes_example),
      systemPrompt: asText(data.system_prompt),
      postHistoryInstructions: asText(data.post_history_instructions),
      alternateGreetings: asTextArray(
        data.alternate_greetings,
        MAX_ALTERNATE_GREETINGS,
      ).filter(greeting => greeting.trim().length > 0),
      creatorNotes: asText(data.creator_notes ?? data.creatorcomment),
      tags: asTextArray(data.tags, 50),
      worldBook: parseWorldBook(data.character_book),
      source: 'imported',
      specVersion,
    },
  };
}

export function parseCharacterCardJson(text: string): ParsedCharacterCard {
  if (text.length > MAX_CARD_JSON_BYTES) {
    throw new TavernCardError('tooLarge', 'Character card JSON is too large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TavernCardError('invalid', 'Character card is not valid JSON');
  }
  return parseCharacterCardObject(parsed);
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 16777216 +
    bytes[offset + 1] * 65536 +
    bytes[offset + 2] * 256 +
    bytes[offset + 3]
  );
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

/**
 * Extract the embedded card JSON text from PNG bytes. Cards embed a
 * base64-encoded JSON payload in a tEXt/iTXt chunk: keyword `ccv3`
 * (v3, preferred) or `chara` (v2).
 */
export function extractPngCardJson(bytes: Uint8Array): string {
  if (bytes.length > MAX_CARD_FILE_BYTES) {
    throw new TavernCardError('tooLarge', 'Character card file is too large');
  }
  if (
    bytes.length < PNG_SIGNATURE.length ||
    PNG_SIGNATURE.some((byte, i) => bytes[i] !== byte)
  ) {
    throw new TavernCardError('invalid', 'File is not a PNG image');
  }

  const found: Record<string, string> = {};
  let offset = PNG_SIGNATURE.length;
  while (offset + 8 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = latin1(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length < 0 || dataEnd > bytes.length) {
      break;
    }
    const data = bytes.subarray(dataStart, dataEnd);

    if (type === 'tEXt' || type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin1(data.subarray(0, nul)).trim().toLowerCase();
        if (keyword === 'chara' || keyword === 'ccv3') {
          let payload: string;
          if (type === 'tEXt') {
            payload = latin1(data.subarray(nul + 1));
          } else {
            // iTXt: keyword\0 compressionFlag compressionMethod
            // language\0 translatedKeyword\0 text
            const compressionFlag = data[nul + 1];
            if (compressionFlag !== 0) {
              throw new TavernCardError(
                'unsupported',
                'Compressed PNG card text is not supported',
              );
            }
            let cursor = nul + 3;
            const langEnd = data.indexOf(0, cursor);
            if (langEnd === -1) {
              cursor = data.length;
            } else {
              const translatedEnd = data.indexOf(0, langEnd + 1);
              cursor = translatedEnd === -1 ? data.length : translatedEnd + 1;
            }
            payload = Buffer.from(data.subarray(cursor)).toString('utf8');
          }
          found[keyword] = payload.trim();
        }
      }
    }

    if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4; // skip CRC
  }

  const base64 = found.ccv3 ?? found.chara;
  if (!base64) {
    throw new TavernCardError(
      'invalid',
      'PNG does not contain an embedded character card',
    );
  }
  const json = Buffer.from(base64, 'base64').toString('utf8');
  if (!json.trim()) {
    throw new TavernCardError('invalid', 'Embedded character card is empty');
  }
  return json;
}

export function parsePngCharacterCard(bytes: Uint8Array): ParsedCharacterCard {
  return parseCharacterCardJson(extractPngCardJson(bytes));
}

export function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)
  );
}
