/**
 * Jest mock for `@pocketpalai/react-native-speech/engine-sdk`.
 *
 * The real subpath ships untranspiled source + TurboModule bindings.
 * The cloud TTS engine only needs `neuralAudioPlayer`; tests assert on
 * these jest.fn()s and can make play() hang or reject to drive the
 * stop/error paths.
 */

export const neuralAudioPlayer = {
  play: jest.fn(() => Promise.resolve()),
  stop: jest.fn(() => Promise.resolve()),
  endUtterance: jest.fn(() => Promise.resolve()),
  endHeldPause: jest.fn(() => Promise.resolve()),
  pause: jest.fn(() => Promise.resolve(false)),
  resume: jest.fn(() => Promise.resolve(false)),
  isSpeaking: jest.fn(() => Promise.resolve(false)),
};

export class NeuralAudioPlayer {
  play = neuralAudioPlayer.play;
  stop = neuralAudioPlayer.stop;
  endUtterance = neuralAudioPlayer.endUtterance;
}
