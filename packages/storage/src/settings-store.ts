import type { AuthorizedOrigin, YakouSettings } from '@yakou/shared-types';
import { DEFAULT_YAKOU_SETTINGS, YakouSettingsSchema } from '@yakou/shared-types';
import type { YakouDatabase } from './db.js';

export async function getSettings(db: YakouDatabase): Promise<YakouSettings> {
  const row = await db.settings.get('app');
  if (!row) return { ...DEFAULT_YAKOU_SETTINGS };
  const parsed = YakouSettingsSchema.safeParse(row.value);
  return parsed.success ? parsed.data : { ...DEFAULT_YAKOU_SETTINGS };
}

export async function updateSettings(
  db: YakouDatabase,
  patch: Partial<YakouSettings>,
): Promise<YakouSettings> {
  const current = await getSettings(db);
  const merged = YakouSettingsSchema.parse({
    ...current,
    ...patch,
    ...(patch.translation ? { translation: { ...current.translation, ...patch.translation } } : {}),
    ...(patch.ocr ? { ocr: { ...current.ocr, ...patch.ocr } } : {}),
  });
  await db.settings.put({
    key: 'app',
    value: merged,
    updatedAt: new Date().toISOString(),
  });
  return merged;
}

export async function listAuthorizedOrigins(db: YakouDatabase): Promise<AuthorizedOrigin[]> {
  return db.authorizedOrigins.orderBy('origin').toArray();
}

export async function setOriginAuthorized(
  db: YakouDatabase,
  origin: string,
  enabled: boolean,
): Promise<void> {
  const parsed = new URL(origin);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// origins can be authorized.');
  }
  const normalized = parsed.origin;
  if (enabled) {
    await db.authorizedOrigins.put({
      origin: normalized,
      enabledAt: new Date().toISOString(),
    });
  } else {
    await db.authorizedOrigins.delete(normalized);
  }
}

export async function isOriginAuthorized(db: YakouDatabase, origin: string): Promise<boolean> {
  try {
    const normalized = new URL(origin).origin;
    const row = await db.authorizedOrigins.get(normalized);
    return Boolean(row);
  } catch {
    return false;
  }
}
