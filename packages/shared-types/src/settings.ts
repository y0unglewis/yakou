import { z } from 'zod';

export const ThemePreferenceSchema = z.enum(['dark', 'light', 'system']);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;

export const LocaleSchema = z.enum(['vi', 'en', 'ja']);
export type Locale = z.infer<typeof LocaleSchema>;

export const YakouSettingsSchema = z.object({
  theme: ThemePreferenceSchema.default('dark'),
  locale: LocaleSchema.default('vi'),
  showFurigana: z.boolean().default(true),
  showSinoVi: z.boolean().default(true),
  showEnglish: z.boolean().default(true),
  captureSentenceByDefault: z.boolean().default(false),
  captureSourceUrlByDefault: z.boolean().default(false),
  popupMaxCandidates: z.number().int().min(1).max(10).default(5),
});

export type YakouSettings = z.infer<typeof YakouSettingsSchema>;

export const DEFAULT_YAKOU_SETTINGS: YakouSettings = {
  theme: 'dark',
  locale: 'vi',
  showFurigana: true,
  showSinoVi: true,
  showEnglish: true,
  captureSentenceByDefault: false,
  captureSourceUrlByDefault: false,
  popupMaxCandidates: 5,
};

export interface AuthorizedOrigin {
  origin: string;
  enabledAt: string;
}
