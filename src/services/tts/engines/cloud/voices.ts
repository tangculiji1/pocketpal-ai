import type {Voice} from '../../types';

/**
 * Preset OpenAI speech voices, warmest first. `coral`, `nova` and
 * `shimmer` are the soft female voices closest to a gentle older-sister
 * tone; relay services usually expose the same ids. Anything else the
 * user's service offers goes in the custom-voice field.
 */
export const CLOUD_VOICES: Voice[] = [
  {id: 'coral', name: 'Coral', engine: 'cloud', gender: 'f'},
  {id: 'nova', name: 'Nova', engine: 'cloud', gender: 'f'},
  {id: 'shimmer', name: 'Shimmer', engine: 'cloud', gender: 'f'},
  {id: 'sage', name: 'Sage', engine: 'cloud'},
  {id: 'verse', name: 'Verse', engine: 'cloud'},
  {id: 'ballad', name: 'Ballad', engine: 'cloud'},
  {id: 'alloy', name: 'Alloy', engine: 'cloud'},
  {id: 'ash', name: 'Ash', engine: 'cloud', gender: 'm'},
  {id: 'echo', name: 'Echo', engine: 'cloud', gender: 'm'},
  {id: 'fable', name: 'Fable', engine: 'cloud'},
  {id: 'onyx', name: 'Onyx', engine: 'cloud', gender: 'm'},
];
