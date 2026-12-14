import {Platform} from 'react-native';

import {makeAutoObservable, runInAction} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {makePersistable} from 'mobx-persist-store';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {
  pick,
  types,
  isErrorWithCode,
  errorCodes,
} from '@react-native-documents/picker';
import {v4 as uuidv4} from 'uuid';
import 'react-native-get-random-values';
import {Buffer} from 'buffer';

import {
  isPngBytes,
  MAX_CARD_FILE_BYTES,
  parseCharacterCardJson,
  parsePngCharacterCard,
  TavernCardError,
} from '../services/tavern/cardParser';
import {sampleCharacter} from '../services/tavern/sampleCharacter';
import {
  DEFAULT_TAVERN_PERSONA,
  type TavernCharacter,
  type TavernPersona,
  type TavernWorldBookEntry,
} from '../services/tavern/types';

const AVATAR_DIR = () => `${RNFS.DocumentDirectoryPath}/tavern-avatars`;

export function tavernAvatarUri(character: TavernCharacter): string | null {
  if (!character.avatarFile) {
    return null;
  }
  return `file://${AVATAR_DIR()}/${character.avatarFile}`;
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeCharacter(value: unknown): TavernCharacter | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.name) {
    return null;
  }
  const text = (field: string) =>
    typeof value[field] === 'string' ? value[field] : '';
  return {
    id: value.id,
    name: String(value.name),
    description: text('description'),
    personality: text('personality'),
    scenario: text('scenario'),
    firstMes: text('firstMes'),
    mesExample: text('mesExample'),
    systemPrompt: text('systemPrompt'),
    postHistoryInstructions: text('postHistoryInstructions'),
    alternateGreetings: Array.isArray(value.alternateGreetings)
      ? value.alternateGreetings.filter(
          (item: unknown): item is string => typeof item === 'string',
        )
      : [],
    creatorNotes: text('creatorNotes'),
    tags: Array.isArray(value.tags)
      ? value.tags.filter(
          (item: unknown): item is string => typeof item === 'string',
        )
      : [],
    avatarFile:
      typeof value.avatarFile === 'string' ? value.avatarFile : undefined,
    worldBook: Array.isArray(value.worldBook)
      ? value.worldBook.filter(isRecord).map((entry: any, index: number) => ({
          id: typeof entry.id === 'string' ? entry.id : `wb-${index}`,
          name: typeof entry.name === 'string' ? entry.name : '',
          keys: Array.isArray(entry.keys) ? entry.keys : [],
          secondaryKeys: Array.isArray(entry.secondaryKeys)
            ? entry.secondaryKeys
            : [],
          content: typeof entry.content === 'string' ? entry.content : '',
          enabled: entry.enabled !== false,
          constant: entry.constant === true,
          selective: entry.selective === true,
          selectiveLogic:
            typeof entry.selectiveLogic === 'number' ? entry.selectiveLogic : 0,
          insertionOrder:
            typeof entry.insertionOrder === 'number'
              ? entry.insertionOrder
              : index,
          priority: typeof entry.priority === 'number' ? entry.priority : 0,
          caseSensitive: entry.caseSensitive === true,
        }))
      : [],
    source:
      value.source === 'sample' || value.source === 'manual'
        ? value.source
        : 'imported',
    specVersion:
      typeof value.specVersion === 'string' ? value.specVersion : 'manual',
    createdAt: typeof value.createdAt === 'number' ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
  };
}

/**
 * Tavern mode state: characters, the user persona, and which character
 * each chat session belongs to. Persisted in AsyncStorage so cover
 * installs keep everything; avatar PNGs live in Documents and are
 * referenced by filename only (container paths change across installs).
 */
class TavernStore {
  characters: TavernCharacter[] = [];
  persona: TavernPersona = {...DEFAULT_TAVERN_PERSONA};
  sessionCharacters: Record<string, string> = {};
  seededSample = false;

  constructor() {
    makeAutoObservable(this);
    makePersistable(this, {
      name: 'TavernStore',
      properties: [
        'characters',
        'persona',
        'sessionCharacters',
        'seededSample',
      ],
      storage: AsyncStorage,
    }).then(() => this.afterHydration());
  }

  private afterHydration() {
    runInAction(() => {
      this.characters = (Array.isArray(this.characters) ? this.characters : [])
        .map(normalizeCharacter)
        .filter((c): c is TavernCharacter => c !== null);
      if (!isRecord(this.persona)) {
        this.persona = {...DEFAULT_TAVERN_PERSONA};
      }
      if (!isRecord(this.sessionCharacters)) {
        this.sessionCharacters = {};
      }
      if (!this.seededSample) {
        this.seededSample = true;
        if (!this.characters.some(c => c.source === 'sample')) {
          this.characters = [sampleCharacter(Date.now()), ...this.characters];
        }
      }
    });
  }

  getCharacter(id: string): TavernCharacter | undefined {
    return this.characters.find(c => c.id === id);
  }

  characterForSession(sessionId: string | null): TavernCharacter | undefined {
    if (!sessionId) {
      return undefined;
    }
    const characterId = this.sessionCharacters[sessionId];
    return characterId ? this.getCharacter(characterId) : undefined;
  }

  bindSession(sessionId: string, characterId: string) {
    this.sessionCharacters = {
      ...this.sessionCharacters,
      [sessionId]: characterId,
    };
  }

  setPersona(persona: TavernPersona) {
    this.persona = {
      name: persona.name.trim() || DEFAULT_TAVERN_PERSONA.name,
      description: persona.description,
    };
  }

  createCharacter(
    fields: Partial<TavernCharacter> & {name: string},
  ): TavernCharacter {
    const now = Date.now();
    const character: TavernCharacter = {
      id: uuidv4(),
      name: fields.name.trim(),
      description: fields.description ?? '',
      personality: fields.personality ?? '',
      scenario: fields.scenario ?? '',
      firstMes: fields.firstMes ?? '',
      mesExample: fields.mesExample ?? '',
      systemPrompt: fields.systemPrompt ?? '',
      postHistoryInstructions: fields.postHistoryInstructions ?? '',
      alternateGreetings: fields.alternateGreetings ?? [],
      creatorNotes: fields.creatorNotes ?? '',
      tags: fields.tags ?? [],
      avatarFile: fields.avatarFile,
      worldBook: fields.worldBook ?? [],
      source: fields.source ?? 'manual',
      specVersion: fields.specVersion ?? 'manual',
      createdAt: now,
      updatedAt: now,
    };
    this.characters = [character, ...this.characters];
    return character;
  }

  updateCharacter(id: string, updates: Partial<TavernCharacter>) {
    this.characters = this.characters.map(c =>
      c.id === id ? {...c, ...updates, id: c.id, updatedAt: Date.now()} : c,
    );
  }

  async deleteCharacter(id: string): Promise<void> {
    const character = this.getCharacter(id);
    runInAction(() => {
      this.characters = this.characters.filter(c => c.id !== id);
      const next = {...this.sessionCharacters};
      for (const [sessionId, characterId] of Object.entries(next)) {
        if (characterId === id) {
          delete next[sessionId];
        }
      }
      this.sessionCharacters = next;
    });
    if (character?.avatarFile) {
      try {
        await RNFS.unlink(`${AVATAR_DIR()}/${character.avatarFile}`);
      } catch {
        // Avatar already gone; deletion of the character still stands.
      }
    }
  }

  toggleWorldBookEntry(characterId: string, entryId: string) {
    const character = this.getCharacter(characterId);
    if (!character) {
      return;
    }
    this.updateCharacter(characterId, {
      worldBook: character.worldBook.map(entry =>
        entry.id === entryId ? {...entry, enabled: !entry.enabled} : entry,
      ),
    });
  }

  upsertWorldBookEntry(characterId: string, entry: TavernWorldBookEntry) {
    const character = this.getCharacter(characterId);
    if (!character) {
      return;
    }
    const exists = character.worldBook.some(e => e.id === entry.id);
    this.updateCharacter(characterId, {
      worldBook: exists
        ? character.worldBook.map(e => (e.id === entry.id ? entry : e))
        : [...character.worldBook, entry],
    });
  }

  removeWorldBookEntry(characterId: string, entryId: string) {
    const character = this.getCharacter(characterId);
    if (!character) {
      return;
    }
    this.updateCharacter(characterId, {
      worldBook: character.worldBook.filter(e => e.id !== entryId),
    });
  }

  /**
   * Pick a PNG/JSON character card and import it. Returns the imported
   * character, or null when the user cancels. Throws TavernCardError for
   * invalid/oversized cards so the UI can show a friendly message.
   */
  async importCharacterCard(): Promise<TavernCharacter | null> {
    let files;
    try {
      files = await pick({
        type: Platform.OS === 'ios' ? 'public.data' : [types.allFiles],
      });
    } catch (err: any) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) {
        return null;
      }
      throw err;
    }
    const file = files?.[0];
    if (!file) {
      return null;
    }
    if (file.size && file.size > MAX_CARD_FILE_BYTES) {
      throw new TavernCardError('tooLarge', 'Character card file is too large');
    }

    const base64 = await RNFS.readFile(file.uri, 'base64');
    const bytes = new Uint8Array(Buffer.from(base64, 'base64'));
    if (bytes.length > MAX_CARD_FILE_BYTES) {
      throw new TavernCardError('tooLarge', 'Character card file is too large');
    }

    const id = uuidv4();
    let avatarFile: string | undefined;
    let parsed;
    if (isPngBytes(bytes)) {
      parsed = parsePngCharacterCard(bytes);
      // The card PNG itself is the avatar; keep it in Documents.
      avatarFile = `${id}.png`;
      if (!(await RNFS.exists(AVATAR_DIR()))) {
        await RNFS.mkdir(AVATAR_DIR());
      }
      await RNFS.writeFile(`${AVATAR_DIR()}/${avatarFile}`, base64, 'base64');
    } else {
      parsed = parseCharacterCardJson(Buffer.from(bytes).toString('utf8'));
    }

    const now = Date.now();
    const character: TavernCharacter = {
      ...parsed.character,
      id,
      avatarFile,
      createdAt: now,
      updatedAt: now,
    };
    runInAction(() => {
      this.characters = [character, ...this.characters];
    });
    return character;
  }
}

export const tavernStore = new TavernStore();
