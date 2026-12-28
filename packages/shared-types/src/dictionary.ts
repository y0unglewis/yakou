export type JlptLevel = 'N5' | 'N4' | 'N3' | 'N2' | 'N1';

export type ViMeaningStatus =
  | 'human-reviewed'
  | 'imported'
  | 'ai-reviewed'
  | 'ai-generated'
  | 'unavailable';

export type SinoViSource = 'kanjidic2' | 'unihan-direct' | 'unihan-variant' | 'joyo-variant';

export interface RubySegment {
  text: string;
  reading?: string;
}

export interface KanjiEntry {
  character: string;
  sinoVi: string[];
  sinoViSources?: SinoViSource[];
  variants?: string[];
  onReadings: string[];
  kunReadings: string[];
  meaningsEn: string[];
  strokeCount?: number;
  grade?: number;
  frequency?: number;
}

export interface DictionaryExample {
  ja: string;
  en: string;
  vi: string;
}

export interface DictionarySense {
  senseNumber: number;
  pos: string[];
  meaningsEn: string[];
  meaningsVi: string[];
  viStatus: ViMeaningStatus;
  viProvenance?: string;
  viLicense?: string;
  usageNote?: string;
  example?: DictionaryExample;
}

export interface DictionaryEntry {
  id: string;
  headword: string;
  reading: string;
  altHeadwords: string[];
  altReadings: string[];
  kanji: string[];
  pos: string[];
  jlptLevel?: JlptLevel;
  isCommon: boolean;
  senses: DictionarySense[];
  sources: string[];
}

export interface DictionaryAttribution {
  name: string;
  author: string;
  license: string;
  url: string;
}

export interface BloomDescriptor {
  file: string;
  bitLength: number;
  hashCount: number;
  itemCount: number;
}

export interface DictionaryManifestCounts {
  entries: number;
  kanji: number;
  withViMeanings: number;
  sensesWithVi?: number;
  viByStatus?: Record<ViMeaningStatus, number>;
  kanjiWithSinoVi: number;
  kanjiSinoViBySource?: Record<SinoViSource, number>;
  jlpt: Record<JlptLevel | 'unclassified', number>;
}

export interface DictionaryManifest {
  schemaVersion: number;
  buildHash?: string;
  builtAt: string;
  mode: 'full' | 'seed';
  compression?: 'gzip' | 'none';
  shardCount: number;
  kanjiShardCount: number;
  bloom?: BloomDescriptor;
  counts: DictionaryManifestCounts;
  attributions: DictionaryAttribution[];
}

/**
 * Compact on-disk v2 dictionary shapes (default/empty fields stripped before gzip).
 * Hydrated cleanly at runtime by @yakou/dictionary codec.
 */
export interface CompactDictionarySense {
  senseNumber: number;
  pos: string[];
  meaningsEn: string[];
  meaningsVi?: string[];
  viStatus?: ViMeaningStatus;
  viProvenance?: string;
  viLicense?: string;
  usageNote?: string;
  example?: DictionaryExample;
}

export interface CompactDictionaryEntry {
  id: string;
  headword: string;
  reading: string;
  altHeadwords?: string[];
  altReadings?: string[];
  kanji?: string[];
  pos: string[];
  jlptLevel?: JlptLevel;
  isCommon?: boolean;
  senses: CompactDictionarySense[];
  sources?: string[];
}

export interface VocabShard {
  keys: Record<string, string[]>;
  entries: Record<string, DictionaryEntry | CompactDictionaryEntry>;
}

export type KanjiShard = Record<string, KanjiEntry>;

export interface DeinflectionTrace {
  surface: string;
  baseForm: string;
  reasons: string[];
}

export type MatchType = 'exact' | 'reading' | 'deinflected' | 'prefix';

export interface LookupCandidate {
  entry: DictionaryEntry;
  matchType: MatchType;
  score: number;
  matchedTerm: string;
  deinflection?: DeinflectionTrace;
  ruby: RubySegment[];
  kanjiDetails: KanjiEntry[];
}

export interface TokenSegment {
  surface: string;
  start: number;
  end: number;
  found: boolean;
  entryId?: string;
  baseForm?: string;
  reading?: string;
}

export interface LookupResponse {
  query: string;
  normalizedQuery: string;
  isSentence: boolean;
  status: 'ok' | 'not_found' | 'non_japanese' | 'empty' | 'error';
  candidates: LookupCandidate[];
  tokens: TokenSegment[];
  elapsedMs: number;
  errorMessage?: string;
}
