import type { SrsCard, SrsCardType, SrsNote } from '@yakou/shared-types';
import { normalizeJapaneseText, normalizeLookupKey } from '@yakou/japanese-engine';
import { createInitialSchedulingState } from './scheduler.js';

const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/;

export function containsKanji(text: string): boolean {
  return KANJI_RE.test(text);
}

/**
 * Generates Anki-compatible bracket furigana notation (e.g. "夜行[やこう]")
 * when headword contains Kanji and differs from the kana reading.
 */
export function buildFuriganaNotation(headword: string, reading: string): string {
  const h = headword.trim();
  const r = reading.trim();
  if (!h) return r;
  if (!r || h === r || !containsKanji(h)) return h;
  return `${h}[${r}]`;
}

/**
 * Masks the target headword (or reading fallback) inside an example sentence.
 * Returns null when the sentence does not contain the target word.
 */
export function buildClozeSentence(
  sentence: string,
  headword: string,
  reading: string,
): { masked: string; answer: string } | null {
  const cleanSentence = sentence.trim();
  if (!cleanSentence) return null;

  const h = headword.trim();
  if (h && cleanSentence.includes(h)) {
    return {
      masked: cleanSentence.split(h).join('【＿＿＿】'),
      answer: h,
    };
  }

  const r = reading.trim();
  if (r && cleanSentence.includes(r)) {
    return {
      masked: cleanSentence.split(r).join('【＿＿＿】'),
      answer: r,
    };
  }

  return null;
}

export function canGenerateCardType(
  note: Pick<SrsNote, 'headword' | 'reading' | 'meaningsVi' | 'meaningsEn' | 'sentence'>,
  cardType: SrsCardType,
): { eligible: boolean; reason?: string } {
  const headword = note.headword.trim();
  const reading = note.reading.trim();
  const hasVi = note.meaningsVi.some((m) => m.trim().length > 0);
  const hasEn = note.meaningsEn.some((m) => m.trim().length > 0);
  const hasMeaning = hasVi || hasEn;

  switch (cardType) {
    case 'kanji-to-meaning':
      if (!containsKanji(headword)) {
        return { eligible: false, reason: 'Headword does not contain Kanji.' };
      }
      if (!hasMeaning) {
        return { eligible: false, reason: 'Missing both Vietnamese and English meanings.' };
      }
      return { eligible: true };

    case 'kana-to-meaning':
      if (!reading) return { eligible: false, reason: 'Missing kana reading.' };
      if (!hasMeaning) {
        return { eligible: false, reason: 'Missing both Vietnamese and English meanings.' };
      }
      return { eligible: true };

    case 'vi-to-ja':
      if (!hasVi) return { eligible: false, reason: 'Missing Vietnamese meaning.' };
      return { eligible: true };

    case 'en-to-ja':
      if (!hasEn) return { eligible: false, reason: 'Missing English meaning.' };
      return { eligible: true };

    case 'ja-to-kana':
      if (!containsKanji(headword)) {
        return { eligible: false, reason: 'Headword is already kana-only.' };
      }
      if (!reading || reading === headword) {
        return { eligible: false, reason: 'Reading missing or identical to headword.' };
      }
      return { eligible: true };

    case 'sentence-cloze':
      if (!note.sentence || !buildClozeSentence(note.sentence, headword, reading)) {
        return {
          eligible: false,
          reason: 'Example sentence missing or does not contain the target word.',
        };
      }
      return { eligible: true };

    case 'listening-recognition':
      if (!reading && !headword) {
        return { eligible: false, reason: 'Missing spoken Japanese text.' };
      }
      if (!hasMeaning) {
        return { eligible: false, reason: 'Missing both Vietnamese and English meanings.' };
      }
      return { eligible: true };
  }
}

export function makeStableCardId(noteId: string, cardType: SrsCardType): string {
  return `card_${noteId}_${cardType}`;
}

/**
 * Generates only missing eligible card types for a note.
 * Existing cards and their FSRS scheduling states are NEVER modified or overwritten.
 */
export function generateCardsForNote(
  note: SrsNote,
  enabledCardTypes: SrsCardType[],
  existingCards: SrsCard[] = [],
  now = new Date(),
): SrsCard[] {
  const existingTypes = new Set(existingCards.map((c) => c.cardType));
  const uniqueTypes = [...new Set(enabledCardTypes)];
  const nowIso = now.toISOString();
  const created: SrsCard[] = [];

  for (const cardType of uniqueTypes) {
    if (existingTypes.has(cardType)) continue;
    if (!canGenerateCardType(note, cardType).eligible) continue;

    created.push({
      id: makeStableCardId(note.id, cardType),
      noteId: note.id,
      deckId: note.deckId,
      cardType,
      scheduling: createInitialSchedulingState(now),
      suspended: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return created;
}

function normalizeMeaningAnswer(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.,;:!?()[\]{}"'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getAcceptedAnswersForCard(note: SrsNote, cardType: SrsCardType): string[] {
  switch (cardType) {
    case 'vi-to-ja':
    case 'en-to-ja':
      return [...new Set([note.headword.trim(), note.reading.trim()].filter(Boolean))];
    case 'ja-to-kana':
      return [note.reading.trim()].filter(Boolean);
    case 'sentence-cloze': {
      const cloze = note.sentence
        ? buildClozeSentence(note.sentence, note.headword, note.reading)
        : null;
      return [...new Set([cloze?.answer ?? '', note.headword.trim(), note.reading.trim()].filter(Boolean))];
    }
    case 'kanji-to-meaning':
    case 'kana-to-meaning':
    case 'listening-recognition':
      return [...new Set([...note.meaningsVi, ...note.meaningsEn].map((m) => m.trim()).filter(Boolean))];
  }
}

export function checkTypedAnswer(
  rawInput: string,
  note: SrsNote,
  cardType: SrsCardType,
): { correct: boolean; acceptedAnswers: string[]; normalizedInput: string } {
  const acceptedAnswers = getAcceptedAnswersForCard(note, cardType);
  const isJapaneseTarget =
    cardType === 'vi-to-ja' ||
    cardType === 'en-to-ja' ||
    cardType === 'ja-to-kana' ||
    cardType === 'sentence-cloze';

  if (isJapaneseTarget) {
    const normInput = normalizeLookupKey(normalizeJapaneseText(rawInput));
    if (!normInput) {
      return { correct: false, acceptedAnswers, normalizedInput: '' };
    }
    const correct = acceptedAnswers.some(
      (ans) => normalizeLookupKey(normalizeJapaneseText(ans)) === normInput,
    );
    return { correct, acceptedAnswers, normalizedInput: normInput };
  }

  const normInput = normalizeMeaningAnswer(rawInput);
  if (!normInput) {
    return { correct: false, acceptedAnswers, normalizedInput: '' };
  }
  const correct = acceptedAnswers.some((ans) => {
    const normAns = normalizeMeaningAnswer(ans);
    return normAns === normInput || (normInput.length >= 3 && normAns.includes(normInput));
  });
  return { correct, acceptedAnswers, normalizedInput: normInput };
}
