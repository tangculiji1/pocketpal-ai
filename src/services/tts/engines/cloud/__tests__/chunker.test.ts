import {extractReadyChunks, splitForSpeech, splitSentences} from '../chunker';

describe('splitSentences', () => {
  it('splits CJK sentences without spaces', () => {
    expect(splitSentences('你好呀。今天过得怎么样？很好！')).toEqual([
      '你好呀。',
      '今天过得怎么样？',
      '很好！',
    ]);
  });

  it('splits Latin sentences and keeps the tail', () => {
    expect(splitSentences('Hello world. How are you? Fine')).toEqual([
      'Hello world.',
      'How are you?',
      'Fine',
    ]);
  });

  it('does not split decimals', () => {
    expect(splitSentences('Pi is 3.14 roughly. Yes.')).toEqual([
      'Pi is 3.14 roughly.',
      'Yes.',
    ]);
  });
});

describe('splitForSpeech', () => {
  it('packs short sentences into one chunk', () => {
    expect(splitForSpeech('你好。世界。')).toEqual(['你好。 世界。']);
  });

  it('starts a new chunk past the size cap', () => {
    const a = '甲'.repeat(200) + '。';
    const b = '乙'.repeat(200) + '。';
    expect(splitForSpeech(a + b)).toEqual([a, b]);
  });

  it('hard-splits an over-long sentence at clause boundaries', () => {
    const long =
      Array.from({length: 60}, () => '这是一个分句').join('，') + '。';
    const chunks = splitForSpeech(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(300);
    }
    expect(chunks.join('')).toContain('这是一个分句');
  });

  it('returns nothing for empty text', () => {
    expect(splitForSpeech('   ')).toEqual([]);
  });
});

describe('extractReadyChunks', () => {
  it('holds back an unfinished tail', () => {
    const {chunks, rest} = extractReadyChunks('第一句。第二句还没写完');
    expect(chunks).toEqual(['第一句。']);
    expect(rest).toBe('第二句还没写完');
  });

  it('releases a buffer ending in sentence punctuation', () => {
    const {chunks, rest} = extractReadyChunks('就这一句。');
    expect(chunks).toEqual(['就这一句。']);
    expect(rest).toBe('');
  });

  it('holds a single unfinished sentence', () => {
    const {chunks, rest} = extractReadyChunks('还没说完');
    expect(chunks).toEqual([]);
    expect(rest).toBe('还没说完');
  });
});
