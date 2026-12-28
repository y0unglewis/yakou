export type JlptLevel = 'N5' | 'N4' | 'N3' | 'N2' | 'N1';

export type ViMeaningStatus = 'verified' | 'ai-reviewed' | 'unavailable';

export interface RubySegment {
  text: string;
  reading?: string;
}

export interface KanjiEntry {
  character: string;
  sinoVi: string[];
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

export interface DictionaryManifestCounts {
  entries: number;
  kanji: number;
  withViMeanings: number;
  kanjiWithSinoVi: number;
  jlpt: Record<JlptLevel | 'unclassified', number>;
}

export interface DictionaryManifest {
  schemaVersion: number;
  builtAt: string;
  mode: 'full' | 'seed';
  shardCount: number;
  kanjiShardCount: number;
  counts: DictionaryManifestCounts;
  attributions: DictionaryAttribution[];
}

export interface VocabShard {
  keys: Record<string, string[]>;
  entries: Record<string, DictionaryEntry>;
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
