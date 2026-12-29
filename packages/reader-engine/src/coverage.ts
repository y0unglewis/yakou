import type {
  ReaderFuriganaMode,
  ReaderMode,
  ReaderWordOverride,
  SrsCard,
  SrsNote,
  VocabularyItem,
} from '@yakou/shared-types';
import { normalizeJapaneseText, normalizeLookupKey } from '@yakou/japanese-engine';
import type { ReaderToken } from './chapter-tokenizer.js';

export type TokenKnowledgeStatus = 'known' | 'learning' | 'unknown' | 'unrecognized';

export interface KnowledgeIndex {
  overrides: Map<string, 'known' | 'unknown'>;
  knownKeys: Set<string>;
  learningKeys: Set<string>;
  headwordStatus: Map<string, TokenKnowledgeStatus>;
}

export function makeWordKey(headword: string, reading: string): string {
  return `${normalizeJapaneseText(headword)}::${normalizeLookupKey(reading)}`;
}

export function buildKnowledgeIndex(params: {
  vocabulary: VocabularyItem[];
  srsNotes: SrsNote[];
  srsCards: SrsCard[];
  overrides: ReaderWordOverride[];
}): KnowledgeIndex {
  const overrides = new Map<string, 'known' | 'unknown'>();
  const knownKeys = new Set<string>();
  const learningKeys = new Set<string>();
  const headwordStatus = new Map<string, TokenKnowledgeStatus>();

  const setHeadword = (hw: string, status: TokenKnowledgeStatus) => {
    const norm = normalizeJapaneseText(hw);
    if (!norm) return;
    const prev = headwordStatus.get(norm);
    if (!prev || status === 'known' || (status === 'learning' && prev !== 'known')) {
      headwordStatus.set(norm, status);
    }
  };

  for (const v of params.vocabulary) {
    const key = makeWordKey(v.headword, v.reading);
    learningKeys.add(key);
    setHeadword(v.headword, 'learning');
  }

  const cardsByNote = new Map<string, SrsCard[]>();
  for (const c of params.srsCards) {
    const arr = cardsByNote.get(c.noteId) ?? [];
    arr.push(c);
    cardsByNote.set(c.noteId, arr);
  }

  for (const note of params.srsNotes) {
    const key = makeWordKey(note.headword, note.reading);
    const noteCards = cardsByNote.get(note.id) ?? [];
    const isMastered = noteCards.some(
      (c) =>
        c.scheduling.state === 2 &&
        (c.scheduling.scheduledDays >= 21 || c.scheduling.stability >= 21),
    );
    if (isMastered) {
      knownKeys.add(key);
      learningKeys.delete(key);
      setHeadword(note.headword, 'known');
    } else if (noteCards.length > 0) {
      learningKeys.add(key);
      setHeadword(note.headword, 'learning');
    }
  }

  // Manual Reader overrides take highest precedence without altering FSRS cards
  for (const ov of params.overrides) {
    overrides.set(ov.dedupeKey, ov.status);
    headwordStatus.set(normalizeJapaneseText(ov.headword), ov.status);
  }

  return { overrides, knownKeys, learningKeys, headwordStatus };
}

export function classifyToken(
  token: ReaderToken,
  index: KnowledgeIndex,
): TokenKnowledgeStatus {
  if (!token.found) return 'unrecognized';

  const hw = token.baseForm ?? token.surface;
  const reading = token.reading ?? hw;
  const exactKey = makeWordKey(hw, reading);

  const override = index.overrides.get(exactKey);
  if (override) return override;

  if (index.knownKeys.has(exactKey)) return 'known';
  if (index.learningKeys.has(exactKey)) return 'learning';

  const hwFallback = index.headwordStatus.get(normalizeJapaneseText(hw));
  if (hwFallback) return hwFallback;

  return 'unknown';
}

export function shouldShowFurigana(params: {
  token: ReaderToken;
  status: TokenKnowledgeStatus;
  furiganaMode: ReaderFuriganaMode;
  readingMode: ReaderMode;
  revealed?: boolean;
}): boolean {
  const { token, status, furiganaMode, readingMode, revealed } = params;
  if (!token.hasKanji || !token.reading || token.reading === token.surface) {
    return false;
  }
  if (revealed) return true;
  if (readingMode === 'challenge' || readingMode === 'natural') return false;

  switch (furiganaMode) {
    case 'always':
      return true;
    case 'unknown':
      return status === 'unknown' || status === 'unrecognized';
    case 'hide-mastered':
      return status !== 'known';
    case 'none':
      return false;
  }
}

export interface UnknownWordFrequency {
  surface: string;
  baseForm: string;
  reading: string;
  count: number;
}

export interface ChapterCoverageSummary {
  totalJapaneseTokens: number;
  recognizedTokens: number;
  unrecognizedTokens: number;
  knownTokens: number;
  learningTokens: number;
  unknownTokens: number;
  approximateCoveragePct: number;
  uniqueUnknownWords: UnknownWordFrequency[];
  disclaimer: string;
}

export function computeChapterCoverage(
  tokenizedParagraphs: ReaderToken[][],
  index: KnowledgeIndex,
): ChapterCoverageSummary {
  let totalJapaneseTokens = 0;
  let recognizedTokens = 0;
  let unrecognizedTokens = 0;
  let knownTokens = 0;
  let learningTokens = 0;
  let unknownTokens = 0;

  const unknownFreq = new Map<string, UnknownWordFrequency>();

  for (const tokens of tokenizedParagraphs) {
    for (const tok of tokens) {
      if (!tok.isJapanese) continue;
      totalJapaneseTokens += 1;
      const status = classifyToken(tok, index);
      if (status === 'unrecognized') {
        unrecognizedTokens += 1;
      } else {
        recognizedTokens += 1;
        if (status === 'known') knownTokens += 1;
        else if (status === 'learning') learningTokens += 1;
        else {
          unknownTokens += 1;
          const baseForm = tok.baseForm ?? tok.surface;
          const key = makeWordKey(baseForm, tok.reading ?? baseForm);
          const prev = unknownFreq.get(key);
          if (prev) {
            prev.count += 1;
          } else {
            unknownFreq.set(key, {
              surface: tok.surface,
              baseForm,
              reading: tok.reading ?? '',
              count: 1,
            });
          }
        }
      }
    }
  }

  const approximateCoveragePct =
    totalJapaneseTokens > 0
      ? Number((((knownTokens + learningTokens) / totalJapaneseTokens) * 100).toFixed(1))
      : 0;

  const uniqueUnknownWords = [...unknownFreq.values()]
    .sort((a, b) => b.count - a.count || a.baseForm.localeCompare(b.baseForm, 'ja'))
    .slice(0, 50);

  return {
    totalJapaneseTokens,
    recognizedTokens,
    unrecognizedTokens,
    knownTokens,
    learningTokens,
    unknownTokens,
    approximateCoveragePct,
    uniqueUnknownWords,
    disclaimer:
      'Độ bao phủ chỉ là ước tính từ vựng dựa trên trạng thái FSRS/đánh dấu thủ công cục bộ, không phải điểm đọc hiểu thực tế hay chứng chỉ JLPT.',
  };
}
