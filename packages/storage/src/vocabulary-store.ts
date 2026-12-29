import type {
  CreateVocabularyInput,
  DuplicateCheckResult,
  UpdateVocabularyInput,
  VocabularyFilter,
  VocabularyItem,
} from '@yakou/shared-types';
import {
  CreateVocabularyInputSchema,
  UpdateVocabularyInputSchema,
} from '@yakou/shared-types';
import { normalizeJapaneseText, normalizeLookupKey } from '@yakou/japanese-engine';
import type { YakouDatabase } from './db.js';

export function buildDedupeKey(headword: string, reading: string): string {
  const h = normalizeJapaneseText(headword);
  const r = normalizeLookupKey(reading);
  return `${h}::${r}`;
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `voc_${crypto.randomUUID()}`;
  }
  return `voc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function checkDuplicate(
  db: YakouDatabase,
  headword: string,
  reading: string,
): Promise<DuplicateCheckResult> {
  const key = buildDedupeKey(headword, reading);
  const existing = await db.vocabulary.where('dedupeKey').equals(key).first();
  if (existing) {
    return { isDuplicate: true, existing };
  }
  return { isDuplicate: false };
}

export interface SaveVocabularyResult {
  saved: boolean;
  duplicate: boolean;
  item: VocabularyItem;
}

export async function saveVocabulary(
  db: YakouDatabase,
  rawInput: CreateVocabularyInput,
  options?: { onDuplicate?: 'reject' | 'update' },
): Promise<SaveVocabularyResult> {
  const input = CreateVocabularyInputSchema.parse(rawInput);
  const dedupeKey = buildDedupeKey(input.headword, input.reading);
  const existing = await db.vocabulary.where('dedupeKey').equals(dedupeKey).first();
  const now = new Date().toISOString();

  if (existing) {
    if (options?.onDuplicate === 'update') {
      const updated: VocabularyItem = {
        ...existing,
        ...input,
        id: existing.id,
        dedupeKey,
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      await db.vocabulary.put(updated);
      return { saved: true, duplicate: true, item: updated };
    }
    return { saved: false, duplicate: true, item: existing };
  }

  const item: VocabularyItem = {
    id: generateId(),
    dedupeKey,
    dictionaryId: input.dictionaryId,
    headword: normalizeJapaneseText(input.headword),
    reading: normalizeJapaneseText(input.reading),
    meaningsVi: input.meaningsVi,
    viStatus: input.viStatus,
    meaningsEn: input.meaningsEn,
    sinoVi: input.sinoVi,
    pos: input.pos,
    jlptLevel: input.jlptLevel,
    sentence: input.sentence,
    translationVi: input.translationVi,
    translationEn: input.translationEn,
    translationProvider: input.translationProvider,
    grammarNotes: input.grammarNotes,
    notes: input.notes,
    tags: [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))],
    source: input.source,
    additionalSentences: input.additionalSentences,
    ocrProvenance: input.ocrProvenance,
    ocrImageAttachmentId: input.ocrImageAttachmentId,
    createdAt: now,
    updatedAt: now,
  };

  await db.vocabulary.add(item);
  return { saved: true, duplicate: false, item };
}

export async function updateVocabulary(
  db: YakouDatabase,
  id: string,
  rawPatch: UpdateVocabularyInput,
): Promise<VocabularyItem | null> {
  const patch = UpdateVocabularyInputSchema.parse(rawPatch);
  let result: VocabularyItem | null = null;

  await db.transaction('rw', [db.vocabulary, db.srsNotes], async () => {
    const existing = await db.vocabulary.get(id);
    if (!existing) return;

    const nowIso = new Date().toISOString();
    const updated: VocabularyItem = {
      ...existing,
      ...(patch.meaningsVi !== undefined ? { meaningsVi: patch.meaningsVi } : {}),
      ...(patch.viStatus !== undefined ? { viStatus: patch.viStatus } : {}),
      ...(patch.meaningsEn !== undefined ? { meaningsEn: patch.meaningsEn } : {}),
      ...(patch.sentence !== undefined ? { sentence: patch.sentence || undefined } : {}),
      ...(patch.translationVi !== undefined ? { translationVi: patch.translationVi || undefined } : {}),
      ...(patch.translationEn !== undefined ? { translationEn: patch.translationEn || undefined } : {}),
      ...(patch.translationProvider !== undefined
        ? { translationProvider: patch.translationProvider || undefined }
        : {}),
      ...(patch.grammarNotes !== undefined ? { grammarNotes: patch.grammarNotes || undefined } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes || undefined } : {}),
      ...(patch.tags !== undefined
        ? { tags: [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))] }
        : {}),
      ...(patch.jlptLevel !== undefined ? { jlptLevel: patch.jlptLevel ?? undefined } : {}),
      ...(patch.additionalSentences !== undefined
        ? { additionalSentences: patch.additionalSentences }
        : {}),
      ...(patch.ocrProvenance !== undefined ? { ocrProvenance: patch.ocrProvenance } : {}),
      ...(patch.ocrImageAttachmentId !== undefined
        ? { ocrImageAttachmentId: patch.ocrImageAttachmentId ?? undefined }
        : {}),
      updatedAt: nowIso,
    };

    await db.vocabulary.put(updated);

    // Sync edited fields to linked SRS note WITHOUT touching srsCards scheduling or reviewLogs
    const linkedNote = await db.srsNotes.where('vocabularyId').equals(id).first();
    if (linkedNote) {
      await db.srsNotes.put({
        ...linkedNote,
        meaningsVi: updated.meaningsVi,
        viStatus: updated.viStatus,
        meaningsEn: updated.meaningsEn,
        sentence: updated.sentence,
        translationVi: updated.translationVi,
        translationEn: updated.translationEn,
        translationProvider: updated.translationProvider,
        grammarNotes: updated.grammarNotes,
        notes: updated.notes,
        tags: updated.tags,
        jlptLevel: updated.jlptLevel,
        additionalSentences: updated.additionalSentences,
        updatedAt: nowIso,
      });
    }

    result = updated;
  });

  return result;
}

export async function deleteVocabulary(db: YakouDatabase, id: string): Promise<boolean> {
  const existing = await db.vocabulary.get(id);
  if (!existing) return false;
  await db.transaction('rw', [db.vocabulary, db.ocrAttachments], async () => {
    await db.vocabulary.delete(id);
    const linked = await db.ocrAttachments.where('vocabularyId').equals(id).toArray();
    if (linked.length > 0) {
      await db.ocrAttachments.bulkDelete(linked.map((a) => a.id));
    }
  });
  return true;
}

export async function getVocabularyById(
  db: YakouDatabase,
  id: string,
): Promise<VocabularyItem | undefined> {
  return db.vocabulary.get(id);
}

export async function listVocabulary(
  db: YakouDatabase,
  filter?: VocabularyFilter,
): Promise<VocabularyItem[]> {
  let items = await db.vocabulary.toArray();

  if (filter?.jlptLevel && filter.jlptLevel !== 'ALL') {
    items = items.filter((item) => item.jlptLevel === filter.jlptLevel);
  }

  if (filter?.tag && filter.tag.trim()) {
    const targetTag = filter.tag.trim().toLowerCase();
    items = items.filter((item) => item.tags.some((t) => t.toLowerCase() === targetTag));
  }

  if (filter?.query && filter.query.trim()) {
    const q = filter.query.trim().toLowerCase();
    items = items.filter((item) => {
      const haystacks = [
        item.headword,
        item.reading,
        ...item.meaningsVi,
        ...item.meaningsEn,
        ...item.sinoVi,
        item.sentence ?? '',
        item.notes ?? '',
        ...item.tags,
      ];
      return haystacks.some((h) => h.toLowerCase().includes(q));
    });
  }

  const sortBy = filter?.sortBy ?? 'newest';
  items.sort((a, b) => {
    if (sortBy === 'oldest') return a.createdAt.localeCompare(b.createdAt);
    if (sortBy === 'headword') return a.headword.localeCompare(b.headword, 'ja');
    return b.createdAt.localeCompare(a.createdAt);
  });

  return items;
}

export async function listAllTags(db: YakouDatabase): Promise<string[]> {
  const items = await db.vocabulary.toArray();
  const tagSet = new Set<string>();
  for (const item of items) {
    for (const tag of item.tags) {
      if (tag) tagSet.add(tag);
    }
  }
  return [...tagSet].sort((a, b) => a.localeCompare(b));
}
