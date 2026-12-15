/**
 * Sentence chunking for cloud synthesis.
 *
 * Each chunk is one HTTP request, so chunks balance first-audio latency
 * against request count: complete sentences are packed up to
 * MAX_CHUNK_CHARS, and a single over-long sentence is hard-split at a
 * clause boundary where possible. Handles CJK sentence punctuation
 * (。！？；…) as well as Latin (. ! ? ;) — the library chunker only
 * splits on Latin punctuation followed by whitespace.
 */

export const MAX_CHUNK_CHARS = 300;

const SENTENCE_END = /[。！？；…]+[」』】）)]*|[.!?;]+["'”’)\]]*(?=\s|$)/g;
const CLAUSE_END = /[，、：,;:]/g;

/** Split `text` into sentences, keeping the ending punctuation attached. */
export function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  SENTENCE_END.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SENTENCE_END.exec(text)) !== null) {
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) {
      sentences.push(sentence);
    }
    start = end;
  }
  const tail = text.slice(start).trim();
  if (tail) {
    sentences.push(tail);
  }
  return sentences;
}

function hardSplit(sentence: string, maxChars: number): string[] {
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > maxChars) {
    // Prefer the last clause boundary inside the window; fall back to a
    // plain cut so progress is always made.
    const window = rest.slice(0, maxChars);
    let cut = -1;
    CLAUSE_END.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CLAUSE_END.exec(window)) !== null) {
      cut = match.index + match[0].length;
    }
    if (cut < maxChars / 3) {
      cut = maxChars;
    }
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    parts.push(rest);
  }
  return parts.filter(Boolean);
}

/** Pack complete text into synthesis chunks of at most `maxChars`. */
export function splitForSpeech(
  text: string,
  maxChars: number = MAX_CHUNK_CHARS,
): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const sentence of splitSentences(text)) {
    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      chunks.push(...hardSplit(sentence, maxChars));
    } else if (!current) {
      current = sentence;
    } else if (current.length + 1 + sentence.length <= maxChars) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      current = sentence;
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Streaming variant: pull every *complete* sentence out of a growing
 * buffer, leaving the possibly-unfinished tail behind. A sentence only
 * counts as complete when more text follows it (the next delta might
 * still extend it) or the buffer is already longer than one chunk.
 * Returns the chunks to synthesize now and the remaining buffer.
 */
export function extractReadyChunks(
  buffer: string,
  maxChars: number = MAX_CHUNK_CHARS,
): {chunks: string[]; rest: string} {
  const sentences = splitSentences(buffer);
  if (sentences.length === 0) {
    return {chunks: [], rest: buffer};
  }
  // The last sentence may still grow with the next delta; hold it back
  // unless it already ends in sentence punctuation (it cannot grow past
  // that) or the buffer is long enough that waiting hurts latency more.
  const endsComplete = /[。！？；….!?;][」』】）)"'”’)\]]*\s*$/.test(buffer);
  const holdLast = !endsComplete && buffer.length <= maxChars;
  const ready = holdLast ? sentences.slice(0, -1) : sentences;
  const rest = holdLast ? (sentences[sentences.length - 1] ?? '') : '';
  return {chunks: splitForSpeech(ready.join(' '), maxChars), rest};
}
