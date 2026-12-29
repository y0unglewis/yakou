import type { ImportResult, YakouExportBundleV1 } from '@yakou/shared-types';
import { YakouExportBundleSchema } from '@yakou/shared-types';
import type { YakouDatabase } from './db.js';
import { buildDedupeKey } from './vocabulary-store.js';

const MAX_IMPORT_BYTES = 15 * 1024 * 1024; // 15 MB hard cap

/**
 * Exports personal vocabulary in a portable, versioned JSON format.
 * Explicitly excludes settings and never contains API keys or credentials.
 */
export async function exportVocabularyBundle(
  db: YakouDatabase,
  sourceApp: 'yakou-extension' | 'yakou-web',
): Promise<YakouExportBundleV1> {
  const items = await db.vocabulary.toArray();
  const sorted = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  return {
    format: 'yakou-vocabulary-export',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    sourceApp,
    items: sorted,
  };
}

export type BundleValidationResult =
  | { ok: true; bundle: YakouExportBundleV1 }
  | { ok: false; errors: string[] };

export function validateExportBundle(rawJson: string): BundleValidationResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return { ok: false, errors: ['Empty import payload.'] };
  }
  if (rawJson.length > MAX_IMPORT_BYTES) {
    return { ok: false, errors: ['Import file exceeds maximum allowed size (15 MB).'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, errors: ['Invalid JSON syntax.'] };
  }

  const result = YakouExportBundleSchema.safeParse(parsed);
  if (!result.success) {
    const errors = result.error.issues.map(
      (issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`,
    );
    return { ok: false, errors };
  }

  return { ok: true, bundle: result.data };
}

export async function importVocabularyBundle(
  db: YakouDatabase,
  rawJson: string,
  mode: 'skip' | 'overwrite' = 'skip',
): Promise<ImportResult> {
  const validation = validateExportBundle(rawJson);
  if (!validation.ok) {
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skippedDuplicates: 0,
      errors: validation.errors,
    };
  }

  let imported = 0;
  let updated = 0;
  let skippedDuplicates = 0;

  await db.transaction('rw', db.vocabulary, async () => {
    for (const item of validation.bundle.items) {
      const normalizedKey = buildDedupeKey(item.headword, item.reading);
      const existing = await db.vocabulary.where('dedupeKey').equals(normalizedKey).first();

      if (existing) {
        if (mode === 'overwrite') {
          await db.vocabulary.put({
            ...item,
            id: existing.id,
            dedupeKey: normalizedKey,
            createdAt: existing.createdAt,
            updatedAt: new Date().toISOString(),
          });
          updated += 1;
        } else {
          skippedDuplicates += 1;
        }
        continue;
      }

      const idConflict = await db.vocabulary.get(item.id);
      const finalId = idConflict
        ? `voc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
        : item.id;

      await db.vocabulary.add({
        ...item,
        id: finalId,
        dedupeKey: normalizedKey,
      });
      imported += 1;
    }
  });

  return {
    ok: true,
    imported,
    updated,
    skippedDuplicates,
    errors: [],
  };
}
