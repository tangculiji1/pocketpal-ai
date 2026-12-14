import type {
  TavernCharacter,
  TavernPersona,
  TavernWorldBookEntry,
} from './types';

/** Total character budget for injected world-book content. */
export const WORLD_BOOK_CHAR_BUDGET = 6000;
/** How many recent messages are scanned for world-book keywords. */
export const WORLD_BOOK_SCAN_MESSAGES = 10;

export function substitutePlaceholders(
  text: string,
  names: {user: string; char: string},
): string {
  if (!text) {
    return '';
  }
  return text
    .replace(/\{\{\s*user\s*\}\}/gi, names.user)
    .replace(/\{\{\s*char\s*\}\}/gi, names.char)
    .replace(/<USER>/g, names.user)
    .replace(/<BOT>/g, names.char);
}

function keyMatches(
  key: string,
  scanText: string,
  caseSensitive: boolean,
): boolean {
  const trimmed = key.trim();
  if (!trimmed) {
    return false;
  }
  // Regex keys use the /pattern/flags form found in card exports.
  const regexMatch = trimmed.match(/^\/(.+)\/([a-z]*)$/s);
  if (regexMatch && trimmed.length <= 500) {
    try {
      const flags =
        regexMatch[2].includes('i') || caseSensitive
          ? regexMatch[2]
          : `${regexMatch[2]}i`;
      return new RegExp(regexMatch[1], flags.replace(/[^gimsuy]/g, '')).test(
        scanText,
      );
    } catch {
      // Fall through to plain substring matching for invalid patterns.
    }
  }
  if (caseSensitive) {
    return scanText.includes(trimmed);
  }
  return scanText.toLowerCase().includes(trimmed.toLowerCase());
}

function secondaryGatePasses(
  entry: TavernWorldBookEntry,
  scanText: string,
): boolean {
  if (!entry.selective || entry.secondaryKeys.length === 0) {
    return true;
  }
  const results = entry.secondaryKeys.map(key =>
    keyMatches(key, scanText, entry.caseSensitive),
  );
  switch (entry.selectiveLogic) {
    case 1: // NOT ALL
      return !results.every(Boolean);
    case 2: // NOT ANY
      return !results.some(Boolean);
    case 3: // AND ALL
      return results.every(Boolean);
    case 0: // AND ANY
    default:
      return results.some(Boolean);
  }
}

/**
 * Pick the world-book entries to inject for this turn: enabled entries
 * that are constant or whose keywords appear in the recent messages,
 * ordered by insertion order, within the character budget.
 */
export function selectWorldBookEntries(
  entries: TavernWorldBookEntry[],
  recentTexts: string[],
  budget: number = WORLD_BOOK_CHAR_BUDGET,
): TavernWorldBookEntry[] {
  const scanText = recentTexts.slice(-WORLD_BOOK_SCAN_MESSAGES).join('\n');
  const triggered = entries.filter(entry => {
    if (!entry.enabled || !entry.content.trim()) {
      return false;
    }
    if (entry.constant) {
      return true;
    }
    const primaryHit = entry.keys.some(key =>
      keyMatches(key, scanText, entry.caseSensitive),
    );
    return primaryHit && secondaryGatePasses(entry, scanText);
  });

  triggered.sort((a, b) => {
    if (a.insertionOrder !== b.insertionOrder) {
      return a.insertionOrder - b.insertionOrder;
    }
    return b.priority - a.priority;
  });

  const selected: TavernWorldBookEntry[] = [];
  let used = 0;
  for (const entry of triggered) {
    if (used + entry.content.length > budget && selected.length > 0) {
      continue;
    }
    selected.push(entry);
    used += entry.content.length;
    if (used >= budget) {
      break;
    }
  }
  return selected;
}

export interface TavernPromptInput {
  character: TavernCharacter;
  persona: TavernPersona;
  /** Recent message texts, oldest first, including the new user message. */
  recentTexts: string[];
}

function section(title: string, body: string): string {
  return body.trim() ? `[${title}]\n${body.trim()}` : '';
}

/**
 * Assemble the tavern system prompt for one turn. Order: card system
 * prompt, character definition, persona, example dialogue, triggered
 * world-book entries.
 */
export function buildTavernSystemPrompt(input: TavernPromptInput): string {
  const {character, persona, recentTexts} = input;
  const names = {
    user: persona.name.trim() || 'User',
    char: character.name,
  };
  const sub = (text: string) => substitutePlaceholders(text, names);

  const worldBook = selectWorldBookEntries(character.worldBook, recentTexts)
    .map(entry => sub(entry.content))
    .join('\n\n');

  const personaBody = persona.description.trim()
    ? `${names.user}: ${sub(persona.description)}`
    : '';

  const parts = [
    sub(character.systemPrompt),
    section(`Character: ${character.name}`, sub(character.description)),
    section('Personality', sub(character.personality)),
    section('Scenario', sub(character.scenario)),
    section('User persona', personaBody),
    section('Example dialogue', sub(character.mesExample)),
    section('World info', worldBook),
  ].filter(part => part.trim().length > 0);

  if (parts.length === 0) {
    return `You are ${character.name}. Stay in character and continue the roleplay with ${names.user}.`;
  }
  return parts.join('\n\n');
}

/** Post-history instructions, placeholder-substituted, or ''. */
export function buildTavernPostHistory(input: {
  character: TavernCharacter;
  persona: TavernPersona;
}): string {
  const names = {
    user: input.persona.name.trim() || 'User',
    char: input.character.name,
  };
  return substitutePlaceholders(
    input.character.postHistoryInstructions,
    names,
  ).trim();
}

/** All greetings for a character: first_mes first, then alternates. */
export function tavernGreetings(
  character: TavernCharacter,
  persona: TavernPersona,
): string[] {
  const names = {
    user: persona.name.trim() || 'User',
    char: character.name,
  };
  return [character.firstMes, ...character.alternateGreetings]
    .filter(greeting => greeting.trim().length > 0)
    .map(greeting => substitutePlaceholders(greeting, names));
}
