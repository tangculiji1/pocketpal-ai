import {makeAutoObservable} from 'mobx';

import {sampleCharacter} from '../../src/services/tavern/sampleCharacter';
import {
  DEFAULT_TAVERN_PERSONA,
  type TavernCharacter,
  type TavernPersona,
} from '../../src/services/tavern/types';

class MockTavernStore {
  characters: TavernCharacter[] = [sampleCharacter(0)];
  persona: TavernPersona = {...DEFAULT_TAVERN_PERSONA};
  sessionCharacters: Record<string, string> = {};
  seededSample = true;

  importCharacterCard: jest.Mock;
  deleteCharacter: jest.Mock;

  constructor() {
    makeAutoObservable(this, {
      importCharacterCard: false,
      deleteCharacter: false,
    } as any);
    this.importCharacterCard = jest.fn(async () => null);
    this.deleteCharacter = jest.fn(async (id: string) => {
      this.characters = this.characters.filter(c => c.id !== id);
    });
  }

  getCharacter(id: string) {
    return this.characters.find(c => c.id === id);
  }

  characterForSession(sessionId: string | null) {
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
    this.persona = persona;
  }

  createCharacter(fields: Partial<TavernCharacter> & {name: string}) {
    const character = {
      ...sampleCharacter(0),
      ...fields,
      id: `mock-${this.characters.length + 1}`,
      source: 'manual' as const,
    };
    this.characters = [character, ...this.characters];
    return character;
  }

  updateCharacter(id: string, updates: Partial<TavernCharacter>) {
    this.characters = this.characters.map(c =>
      c.id === id ? {...c, ...updates} : c,
    );
  }

  toggleWorldBookEntry(characterId: string, entryId: string) {
    const character = this.getCharacter(characterId);
    if (character) {
      this.updateCharacter(characterId, {
        worldBook: character.worldBook.map(entry =>
          entry.id === entryId ? {...entry, enabled: !entry.enabled} : entry,
        ),
      });
    }
  }

  upsertWorldBookEntry(characterId: string, entry: any) {
    const character = this.getCharacter(characterId);
    if (character) {
      this.updateCharacter(characterId, {
        worldBook: [...character.worldBook, entry],
      });
    }
  }

  removeWorldBookEntry(characterId: string, entryId: string) {
    const character = this.getCharacter(characterId);
    if (character) {
      this.updateCharacter(characterId, {
        worldBook: character.worldBook.filter(e => e.id !== entryId),
      });
    }
  }
}

export const mockTavernStore = new MockTavernStore();
export const tavernAvatarUri = jest.fn(() => null);
