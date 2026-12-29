/**
 * Contextual CJK language detection for Japanese, Simplified Chinese, Traditional Chinese,
 * and ambiguous Han-only text.
 *
 * Session language locking concept adapted from Tamkun (https://github.com/congtam88/Tamkun),
 * Copyright (c) congtam88 — MIT License.
 */

export type DetectedTextLanguage =
  | 'ja'
  | 'zh-Hans'
  | 'zh-Hant'
  | 'ambiguous-han'
  | 'mixed'
  | 'other';

export interface LanguageDetectionResult {
  language: DetectedTextLanguage;
  confidence: 'high' | 'medium' | 'low';
  hasKana: boolean;
  kanaCount: number;
  hanCount: number;
  zhHansMarkerCount: number;
  zhHantMarkerCount: number;
  reason: string;
}

const KANA_GLOBAL_RE = /[\u3040-\u309f\u30a0-\u30ff]/g;
const HAN_GLOBAL_RE = /[\u3400-\u4dbf\u4e00-\u9faf\uf900-\ufaff]/g;

/**
 * Strictly non-Shinjitai Simplified Chinese characters that do NOT appear in standard Japanese
 * Jōyō/Shinjitai usage. Intentionally excludes shared/Shinjitai characters like 国, 学, 駅, 体, 時.
 */
const ZH_HANS_EXCLUSIVE_RE =
  /[这们说话请让给没还过里么为从对个机电门问开买东书长见贝马鸟鱼龙风飞华兴认识试词车红蓝银铁钱错钟闭间]/g;

/**
 * Traditional Chinese & Cantonese-specific markers that distinguish zh-Hant from modern Japanese.
 * Intentionally excludes Kyūjitai kanji common in older Japanese names/manga unless paired without kana.
 */
const ZH_HANT_EXCLUSIVE_RE =
  /[這們說請讓給沒還麼為嘅唔喺咗咁嗎呢囉啦吧裏著個機電門問開買東書長見貝馬鳥魚龍風飛華興認識試詞]/g;

export function detectTextLanguage(input: string): LanguageDetectionResult {
  const text = (input ?? '').trim();
  if (!text) {
    return {
      language: 'other',
      confidence: 'low',
      hasKana: false,
      kanaCount: 0,
      hanCount: 0,
      zhHansMarkerCount: 0,
      zhHantMarkerCount: 0,
      reason: 'Empty input',
    };
  }

  const kanaCount = text.match(KANA_GLOBAL_RE)?.length ?? 0;
  const hanCount = text.match(HAN_GLOBAL_RE)?.length ?? 0;
  const zhHansMarkerCount = text.match(ZH_HANS_EXCLUSIVE_RE)?.length ?? 0;
  const zhHantMarkerCount = text.match(ZH_HANT_EXCLUSIVE_RE)?.length ?? 0;
  const hasKana = kanaCount > 0;

  if (kanaCount === 0 && hanCount === 0) {
    return {
      language: 'other',
      confidence: 'high',
      hasKana: false,
      kanaCount: 0,
      hanCount: 0,
      zhHansMarkerCount: 0,
      zhHantMarkerCount: 0,
      reason: 'No kana or Han characters detected',
    };
  }

  // Genuine mixed JP + ZH text (e.g., bilingual/mixed-script bubble)
  if (hasKana && (zhHansMarkerCount >= 2 || zhHantMarkerCount >= 2)) {
    return {
      language: 'mixed',
      confidence: 'medium',
      hasKana: true,
      kanaCount,
      hanCount,
      zhHansMarkerCount,
      zhHantMarkerCount,
      reason: 'Contains both Japanese kana and multiple Chinese-specific markers',
    };
  }

  // Strong Japanese signal: kana present without Chinese-specific marker cluster
  if (hasKana) {
    return {
      language: 'ja',
      confidence: 'high',
      hasKana: true,
      kanaCount,
      hanCount,
      zhHansMarkerCount,
      zhHantMarkerCount,
      reason: 'Contains Japanese kana',
    };
  }

  // Han-only text: distinguish Simplified / Traditional Chinese markers vs ambiguous Han
  if (zhHansMarkerCount > 0 && zhHansMarkerCount >= zhHantMarkerCount) {
    return {
      language: 'zh-Hans',
      confidence: zhHansMarkerCount >= 2 ? 'high' : 'medium',
      hasKana: false,
      kanaCount: 0,
      hanCount,
      zhHansMarkerCount,
      zhHantMarkerCount,
      reason: `Matched ${zhHansMarkerCount} Simplified Chinese marker(s) with no kana`,
    };
  }

  if (zhHantMarkerCount > 0) {
    return {
      language: 'zh-Hant',
      confidence: zhHantMarkerCount >= 2 ? 'high' : 'medium',
      hasKana: false,
      kanaCount: 0,
      hanCount,
      zhHansMarkerCount,
      zhHantMarkerCount,
      reason: `Matched ${zhHantMarkerCount} Traditional/Cantonese marker(s) with no kana`,
    };
  }

  // Shared Han/Kanji (e.g., 日本, 夜行, 学校, 駅, 国, 漢字) — never assume Chinese without markers
  return {
    language: 'ambiguous-han',
    confidence: 'low',
    hasKana: false,
    kanaCount: 0,
    hanCount,
    zhHansMarkerCount: 0,
    zhHantMarkerCount: 0,
    reason: 'Han-only text shared across Japanese and Chinese; manual override available',
  };
}

export type SessionLanguage = 'ja' | 'zh' | 'mixed' | null;

/**
 * Lightweight session-level language tracker adapted from Tamkun (MIT).
 * Keeps track of the dominant comic/page language across multiple regions without locking out
 * manual user overrides.
 */
export class SessionLanguageTracker {
  private current: SessionLanguage = null;

  getCurrent(): SessionLanguage {
    return this.current;
  }

  reset(): void {
    this.current = null;
  }

  override(lang: Exclude<SessionLanguage, null>): void {
    this.current = lang;
  }

  update(samples: string[], modelHint?: 'ja' | 'zh' | 'mixed'): SessionLanguage {
    const joined = samples.filter(Boolean).join('\n');
    const det = detectTextLanguage(joined);
    const isZh = det.language === 'zh-Hans' || det.language === 'zh-Hant';

    if (det.language === 'mixed') {
      this.current = 'mixed';
    } else if (this.current === null) {
      if (det.hasKana) this.current = 'ja';
      else if (isZh) this.current = 'zh';
      else if (modelHint) this.current = modelHint;
    } else if (this.current === 'ja' && isZh && !det.hasKana && det.confidence === 'high') {
      this.current = modelHint === 'zh' ? 'zh' : 'mixed';
    } else if (this.current === 'zh' && det.kanaCount >= 2 && det.zhHansMarkerCount === 0 && det.zhHantMarkerCount === 0) {
      this.current = modelHint === 'ja' ? 'ja' : 'mixed';
    }

    return this.current;
  }
}
