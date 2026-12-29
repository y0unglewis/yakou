import type {
  CreateVocabularyInput,
  OcrAttachment,
  OcrProvenance,
  VocabularyItem,
} from '@yakou/shared-types';
import {
  MAX_OCR_ATTACHMENT_BYTES,
  OcrAttachmentSchema,
  OcrProvenanceSchema,
} from '@yakou/shared-types';
import type { YakouDatabase } from './db.js';
import { saveVocabulary, type SaveVocabularyResult } from './vocabulary-store.js';
import { addVocabularyToDeck } from './srs-store.js';

function generateAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ocrimg_${crypto.randomUUID()}`;
  }
  return `ocrimg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface SaveOcrAttachmentInput {
  vocabularyId: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  dataUrl: string;
  byteLength: number;
}

export async function saveOcrAttachment(
  db: YakouDatabase,
  input: SaveOcrAttachmentInput,
): Promise<OcrAttachment> {
  if (input.byteLength > MAX_OCR_ATTACHMENT_BYTES) {
    throw new Error(
      `OCR image attachment exceeds limit (${Math.round(MAX_OCR_ATTACHMENT_BYTES / 1024)} KB).`,
    );
  }
  if (!input.dataUrl.startsWith(`data:${input.mimeType};base64,`)) {
    throw new Error('OCR attachment dataUrl must match its validated image MIME type.');
  }
  const attachment = OcrAttachmentSchema.parse({
    id: generateAttachmentId(),
    vocabularyId: input.vocabularyId,
    mimeType: input.mimeType,
    width: Math.round(input.width),
    height: Math.round(input.height),
    dataUrl: input.dataUrl,
    byteLength: input.byteLength,
    createdAt: new Date().toISOString(),
  });
  await db.ocrAttachments.put(attachment);
  return attachment;
}

export async function getOcrAttachment(
  db: YakouDatabase,
  id: string,
): Promise<OcrAttachment | undefined> {
  return db.ocrAttachments.get(id);
}

export async function listOcrAttachmentsForVocab(
  db: YakouDatabase,
  vocabularyId: string,
): Promise<OcrAttachment[]> {
  return db.ocrAttachments.where('vocabularyId').equals(vocabularyId).toArray();
}

export async function deleteOcrAttachment(db: YakouDatabase, id: string): Promise<boolean> {
  let deleted = false;
  await db.transaction('rw', [db.ocrAttachments, db.vocabulary, db.srsNotes], async () => {
    const existing = await db.ocrAttachments.get(id);
    if (!existing) return;
    await db.ocrAttachments.delete(id);
    const vocab = await db.vocabulary.get(existing.vocabularyId);
    if (vocab && vocab.ocrImageAttachmentId === id) {
      await db.vocabulary.put({
        ...vocab,
        ocrImageAttachmentId: undefined,
        updatedAt: new Date().toISOString(),
      });
    }
    const note = await db.srsNotes.where('vocabularyId').equals(existing.vocabularyId).first();
    if (note && note.ocrImageAttachmentId === id) {
      await db.srsNotes.put({
        ...note,
        ocrImageAttachmentId: undefined,
        updatedAt: new Date().toISOString(),
      });
    }
    deleted = true;
  });
  return deleted;
}

export interface SaveOcrVocabularyOptions {
  /** Must be explicitly true (user consent) to store the cropped image locally. */
  includeImageAttachment?: boolean;
  attachment?: Omit<SaveOcrAttachmentInput, 'vocabularyId'>;
  ocrProvenance: OcrProvenance;
  addToDeckId?: string;
}

export interface SaveOcrVocabularyResult extends SaveVocabularyResult {
  attachment?: OcrAttachment;
  addedToDeck?: boolean;
}

/**
 * Saves an OCR-mined vocabulary item with provenance, optional user-consented local image attachment,
 * duplicate prevention, and optional deck insertion without altering existing FSRS review history.
 */
export async function saveOcrVocabulary(
  db: YakouDatabase,
  input: CreateVocabularyInput,
  options: SaveOcrVocabularyOptions,
): Promise<SaveOcrVocabularyResult> {
  const provenance = OcrProvenanceSchema.parse(options.ocrProvenance);
  const saveRes = await saveVocabulary(db, {
    ...input,
    ocrProvenance: provenance,
  });

  let finalItem: VocabularyItem = saveRes.item;
  let attachment: OcrAttachment | undefined;

  if (options.includeImageAttachment && options.attachment) {
    attachment = await saveOcrAttachment(db, {
      ...options.attachment,
      vocabularyId: finalItem.id,
    });
    finalItem = {
      ...finalItem,
      ocrProvenance: finalItem.ocrProvenance ?? provenance,
      ocrImageAttachmentId: attachment.id,
      updatedAt: new Date().toISOString(),
    };
    await db.vocabulary.put(finalItem);
  }

  let addedToDeck = false;
  if (options.addToDeckId) {
    await addVocabularyToDeck(db, [finalItem.id], options.addToDeckId);
    addedToDeck = true;
  }

  return {
    ...saveRes,
    item: finalItem,
    attachment,
    addedToDeck,
  };
}
