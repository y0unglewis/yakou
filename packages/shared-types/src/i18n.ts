import type { Locale } from './settings.js';

export interface YakouMessages {
  brandName: string;
  brandSubtitle: string;
  tagline: string;
  navDictionary: string;
  navLexicon: string;
  navTransfer: string;
  navSettings: string;
  searchPlaceholder: string;
  searchButton: string;
  saveWord: string;
  savedWord: string;
  savingWord: string;
  includeSentence: string;
  includeSource: string;
  viMeaningLabel: string;
  viUnavailable: string;
  viHumanReviewedNote: string;
  viImportedNote: string;
  viAiReviewedNote: string;
  viAiGeneratedNote: string;
  enMeaningLabel: string;
  kanjiBreakdown: string;
  sinoViLabel: string;
  kanjiVariantLabel: string;
  deinflectedFrom: string;
  sentenceNotice: string;
  sentenceTokensLabel: string;
  notFoundTitle: string;
  notFoundBody: string;
  nonJapaneseHint: string;
  dictErrorTitle: string;
  noSavedWords: string;
  filterAllLevels: string;
  filterAllTags: string;
  edit: string;
  delete: string;
  cancel: string;
  saveChanges: string;
  confirmDelete: string;
  notesLabel: string;
  tagsLabel: string;
  sentenceLabel: string;
  sourceLabel: string;
  exportJson: string;
  importJson: string;
  importSkipDuplicates: string;
  importOverwriteDuplicates: string;
  themeLabel: string;
  themeDark: string;
  themeLight: string;
  themeSystem: string;
  localeLabel: string;
  furiganaLabel: string;
  sinoViToggleLabel: string;
  englishToggleLabel: string;
  enableOnTab: string;
  openManager: string;
  originSeparationTitle: string;
  originSeparationBody: string;
  localOnlyBadge: string;
  duplicateDetected: string;
  navTranslate: string;
  translateAction: string;
  explainAction: string;
  copyAction: string;
  copiedNotice: string;
  saveWithTranslation: string;
  aiGeneratedBadge: string;
  cachedBadge: string;
  fallbackBadge: string;
  grammarExplanationTitle: string;
  nuanceLabel: string;
  translationViLabel: string;
  translationEnLabel: string;
  consentRequiredError: string;
  modeBuiltIn: string;
  modeGemini: string;
  modeHybrid: string;
  navLearn: string;
  studyNow: string;
  showAnswer: string;
  againLabel: string;
  hardLabel: string;
  goodLabel: string;
  easyLabel: string;
  undoReview: string;
  createDeck: string;
  addToDeck: string;
  dueLabel: string;
  newLabel: string;
  focusModeLabel: string;
  exportTsv: string;
  exportCsv: string;
  navReader: string;
  readerNatural: string;
  readerAssisted: string;
  readerBilingual: string;
  readerChallenge: string;
  readerMining: string;
  sendToReader: string;
  markKnown: string;
  markUnknown: string;
  navManga: string;
  screenshotOcrAction: string;
  ocrHorizontal: string;
  ocrVertical: string;
  ocrAuto: string;
  runOcrAction: string;
  cancelOcrAction: string;
}

const VI_MESSAGES: YakouMessages = {
  brandName: 'Yakou (夜行)',
  brandSubtitle: 'Dạ Hành',
  tagline: 'Hành trình lặng lẽ vào tiếng Nhật.',
  navDictionary: 'Từ điển cục bộ',
  navLexicon: 'Kho từ vựng',
  navTransfer: 'Nhập / Xuất',
  navSettings: 'Cài đặt',
  searchPlaceholder: 'Tra từ hoặc câu tiếng Nhật (ví dụ: 食べませんでした, 諦める)...',
  searchButton: 'Tra cứu',
  saveWord: 'Lưu từ',
  savedWord: 'Đã lưu',
  savingWord: 'Đang lưu...',
  includeSentence: 'Lưu kèm câu gốc',
  includeSource: 'Lưu nguồn trang',
  viMeaningLabel: 'Nghĩa tiếng Việt',
  viUnavailable: 'Chưa có nghĩa tiếng Việt đã kiểm chứng trong gói dữ liệu hiện tại.',
  viHumanReviewedNote: 'Trạng thái: Đã kiểm duyệt thủ công.',
  viImportedNote: 'Trạng thái: Nhập từ nguồn ngoài (chưa kiểm duyệt thủ công).',
  viAiReviewedNote: 'Trạng thái: Đã duyệt bởi AI (chưa kiểm duyệt thủ công).',
  viAiGeneratedNote: 'Trạng thái: Bản nháp tạo bởi AI (chưa kiểm duyệt thủ công).',
  enMeaningLabel: 'Nghĩa tiếng Anh (JMdict)',
  kanjiBreakdown: 'Chữ Hán & Âm Hán Việt',
  sinoViLabel: 'Hán Việt',
  kanjiVariantLabel: 'Biến thể',
  deinflectedFrom: 'Biến thể từ',
  sentenceNotice:
    'Bạn đang chọn một câu. Tra từ điển cục bộ tách từ tự động; nhấn nút Dịch để dịch câu theo chế độ bạn đã chọn.',
  sentenceTokensLabel: 'Các từ trong câu',
  notFoundTitle: 'Không tìm thấy trong từ điển cục bộ',
  notFoundBody: 'Hãy thử chọn từ ngắn hơn hoặc kiểm tra dạng gốc của từ.',
  nonJapaneseHint: 'Vui lòng chọn hoặc nhập văn bản tiếng Nhật.',
  dictErrorTitle: 'Không thể khởi tạo từ điển cục bộ',
  noSavedWords: 'Chưa có từ vựng nào được lưu.',
  filterAllLevels: 'Mọi cấp độ',
  filterAllTags: 'Mọi thẻ',
  edit: 'Sửa',
  delete: 'Xóa',
  cancel: 'Hủy',
  saveChanges: 'Lưu thay đổi',
  confirmDelete: 'Xác nhận xóa từ này?',
  notesLabel: 'Ghi chú',
  tagsLabel: 'Thẻ (phân tách bằng dấu phẩy)',
  sentenceLabel: 'Câu ngữ cảnh',
  sourceLabel: 'Nguồn',
  exportJson: 'Xuất JSON (v1)',
  importJson: 'Nhập JSON (v1)',
  importSkipDuplicates: 'Bỏ qua từ trùng',
  importOverwriteDuplicates: 'Ghi đè từ trùng',
  themeLabel: 'Giao diện',
  themeDark: 'Đêm (Midnight)',
  themeLight: 'Sáng (Ivory)',
  themeSystem: 'Theo hệ thống',
  localeLabel: 'Ngôn ngữ giao diện',
  furiganaLabel: 'Hiển thị Furigana',
  sinoViToggleLabel: 'Hiển thị âm Hán Việt',
  englishToggleLabel: 'Hiển thị nghĩa tiếng Anh',
  enableOnTab: 'Bật Yakou trên trang này',
  openManager: 'Mở kho từ vựng & cài đặt',
  originSeparationTitle: 'Lưu trữ cục bộ tách biệt giữa Extension và Web',
  originSeparationBody:
    'Trình duyệt tách biệt IndexedDB theo nguồn (origin). Để đồng bộ kho từ từ Yakou Extension sang Yakou Studio, hãy xuất tệp JSON (phiên bản 1) rồi nhập tại đây.',
  localOnlyBadge: 'Cục bộ · Ngoại tuyến',
  duplicateDetected: 'Từ này đã có trong kho.',
  navTranslate: 'Dịch thuật',
  translateAction: 'Dịch',
  explainAction: 'Giải thích ngữ pháp',
  copyAction: 'Sao chép',
  copiedNotice: 'Đã sao chép.',
  saveWithTranslation: 'Lưu câu & bản dịch',
  aiGeneratedBadge: 'AI tạo',
  cachedBadge: 'Cache cục bộ',
  fallbackBadge: 'Dự phòng Built-in',
  grammarExplanationTitle: 'Phân tích ngữ pháp',
  nuanceLabel: 'Sắc thái & lưu ý',
  translationViLabel: 'Bản dịch tiếng Việt',
  translationEnLabel: 'Bản dịch tiếng Anh',
  consentRequiredError: 'Cần bật đồng ý gửi văn bản tới Gemini trong Cài đặt Dịch thuật.',
  modeBuiltIn: 'Built-in (trên thiết bị)',
  modeGemini: 'Gemini BYOK',
  modeHybrid: 'Hybrid (Gemini + dự phòng Built-in)',
  navLearn: 'Học FSRS',
  studyNow: 'Học ngay',
  showAnswer: 'Hiện đáp án',
  againLabel: 'Quên',
  hardLabel: 'Khó',
  goodLabel: 'Tốt',
  easyLabel: 'Dễ',
  undoReview: 'Hoàn tác',
  createDeck: 'Tạo bộ thẻ',
  addToDeck: 'Thêm vào bộ thẻ',
  dueLabel: 'Đến hạn',
  newLabel: 'Mới',
  focusModeLabel: 'Tập trung',
  exportTsv: 'Xuất TSV (Anki)',
  exportCsv: 'Xuất CSV (Anki)',
  navReader: 'Đọc hiểu',
  readerNatural: 'Đọc tự nhiên',
  readerAssisted: 'Đọc hỗ trợ',
  readerBilingual: 'Song ngữ',
  readerChallenge: 'Thử thách',
  readerMining: 'Khai thác từ',
  sendToReader: 'Gửi sang Reader',
  markKnown: 'Đánh dấu đã biết',
  markUnknown: 'Đánh dấu chưa biết',
  navManga: 'Manga & OCR',
  screenshotOcrAction: 'Chụp vùng OCR',
  ocrHorizontal: 'Ngang',
  ocrVertical: 'Dọc',
  ocrAuto: 'Tự động',
  runOcrAction: 'Nhận dạng OCR',
  cancelOcrAction: 'Hủy OCR',
};

const EN_MESSAGES: YakouMessages = {
  brandName: 'Yakou (夜行)',
  brandSubtitle: 'Dạ Hành',
  tagline: 'A quiet journey into Japanese.',
  navDictionary: 'Local Dictionary',
  navLexicon: 'Lexicon',
  navTransfer: 'Import / Export',
  navSettings: 'Settings',
  searchPlaceholder: 'Look up Japanese word or sentence (e.g. 食べませんでした, 諦める)...',
  searchButton: 'Lookup',
  saveWord: 'Save',
  savedWord: 'Saved',
  savingWord: 'Saving...',
  includeSentence: 'Include sentence',
  includeSource: 'Include source URL',
  viMeaningLabel: 'Vietnamese meaning',
  viUnavailable: 'Verified Vietnamese meaning is not yet available in this local dataset.',
  viHumanReviewedNote: 'Status: Human-reviewed.',
  viImportedNote: 'Status: Imported (not yet human-reviewed).',
  viAiReviewedNote: 'Status: AI-reviewed (not yet human-reviewed).',
  viAiGeneratedNote: 'Status: AI-generated draft (not yet human-reviewed).',
  enMeaningLabel: 'English meaning (JMdict)',
  kanjiBreakdown: 'Kanji & Sino-Vietnamese',
  sinoViLabel: 'Sino-Vi',
  kanjiVariantLabel: 'Variant',
  deinflectedFrom: 'Inflected from',
  sentenceNotice:
    'Selection looks like a sentence. Local lookup tokenizes words automatically; click Translate for sentence translation.',
  sentenceTokensLabel: 'Tokens in sentence',
  notFoundTitle: 'Not found in local dictionary',
  notFoundBody: 'Try selecting a shorter span or checking the base dictionary form.',
  nonJapaneseHint: 'Please select or enter Japanese text.',
  dictErrorTitle: 'Failed to initialize local dictionary',
  noSavedWords: 'No saved vocabulary yet.',
  filterAllLevels: 'All levels',
  filterAllTags: 'All tags',
  edit: 'Edit',
  delete: 'Delete',
  cancel: 'Cancel',
  saveChanges: 'Save changes',
  confirmDelete: 'Delete this vocabulary item?',
  notesLabel: 'Notes',
  tagsLabel: 'Tags (comma-separated)',
  sentenceLabel: 'Context sentence',
  sourceLabel: 'Source',
  exportJson: 'Export JSON (v1)',
  importJson: 'Import JSON (v1)',
  importSkipDuplicates: 'Skip duplicates',
  importOverwriteDuplicates: 'Overwrite duplicates',
  themeLabel: 'Theme',
  themeDark: 'Night (Midnight)',
  themeLight: 'Day (Ivory)',
  themeSystem: 'System',
  localeLabel: 'Interface language',
  furiganaLabel: 'Show Furigana',
  sinoViToggleLabel: 'Show Sino-Vietnamese readings',
  englishToggleLabel: 'Show English meanings',
  enableOnTab: 'Enable Yakou on this tab',
  openManager: 'Open Vocabulary & Settings',
  originSeparationTitle: 'Separate Extension and Web Storage Origins',
  originSeparationBody:
    'Browsers isolate IndexedDB per origin. To transfer vocabulary from Yakou Extension to Yakou Studio, export a versioned JSON (v1) bundle and import it here.',
  localOnlyBadge: 'Local · Offline',
  duplicateDetected: 'Already saved in your lexicon.',
  navTranslate: 'Translation',
  translateAction: 'Translate',
  explainAction: 'Explain grammar',
  copyAction: 'Copy',
  copiedNotice: 'Copied.',
  saveWithTranslation: 'Save sentence & translation',
  aiGeneratedBadge: 'AI-generated',
  cachedBadge: 'Local cache',
  fallbackBadge: 'Built-in fallback',
  grammarExplanationTitle: 'Grammar notes',
  nuanceLabel: 'Nuance',
  translationViLabel: 'Vietnamese translation',
  translationEnLabel: 'English translation',
  consentRequiredError: 'Enable Gemini external transfer consent in Translation Settings first.',
  modeBuiltIn: 'Built-in (on-device)',
  modeGemini: 'Gemini BYOK',
  modeHybrid: 'Hybrid (Gemini + Built-in fallback)',
  navLearn: 'Learn (FSRS)',
  studyNow: 'Study now',
  showAnswer: 'Show answer',
  againLabel: 'Again',
  hardLabel: 'Hard',
  goodLabel: 'Good',
  easyLabel: 'Easy',
  undoReview: 'Undo',
  createDeck: 'Create deck',
  addToDeck: 'Add to deck',
  dueLabel: 'Due',
  newLabel: 'New',
  focusModeLabel: 'Focus mode',
  exportTsv: 'Export TSV (Anki)',
  exportCsv: 'Export CSV (Anki)',
  navReader: 'Reader',
  readerNatural: 'Natural Reading',
  readerAssisted: 'Assisted Reading',
  readerBilingual: 'Bilingual Reading',
  readerChallenge: 'Challenge Reading',
  readerMining: 'Vocabulary Mining',
  sendToReader: 'Send to Reader',
  markKnown: 'Mark known',
  markUnknown: 'Mark unknown',
  navManga: 'Manga & OCR',
  screenshotOcrAction: 'Capture OCR region',
  ocrHorizontal: 'Horizontal',
  ocrVertical: 'Vertical',
  ocrAuto: 'Auto',
  runOcrAction: 'Run OCR',
  cancelOcrAction: 'Cancel OCR',
};

const JA_MESSAGES: YakouMessages = {
  brandName: 'Yakou (夜行)',
  brandSubtitle: 'Dạ Hành',
  tagline: '静かな日本語の旅。',
  navDictionary: 'ローカル辞書',
  navLexicon: '単語帳',
  navTransfer: 'インポート / エクスポート',
  navSettings: '設定',
  searchPlaceholder: '日本語の単語または文を検索（例：食べませんでした、諦める）...',
  searchButton: '検索',
  saveWord: '保存',
  savedWord: '保存済み',
  savingWord: '保存中...',
  includeSentence: '例文も保存',
  includeSource: '出典URLも保存',
  viMeaningLabel: 'ベトナム語の意味',
  viUnavailable: 'このローカルデータには確認済みのベトナム語訳がまだありません。',
  viHumanReviewedNote: '状態：人手レビュー済み。',
  viImportedNote: '状態：外部インポート（人手レビュー未完了）。',
  viAiReviewedNote: '状態：AIレビュー済み（人手レビュー未完了）。',
  viAiGeneratedNote: '状態：AI生成ドラフト（人手レビュー未完了）。',
  enMeaningLabel: '英語の意味 (JMdict)',
  kanjiBreakdown: '漢字・漢越読み',
  sinoViLabel: '漢越',
  kanjiVariantLabel: '異体字',
  deinflectedFrom: '活用元',
  sentenceNotice:
    '文が選択されています。ローカル辞書は単語を分割表示します。文全体の翻訳は「翻訳」ボタンを押してください。',
  sentenceTokensLabel: '文中の単語',
  notFoundTitle: 'ローカル辞書に見つかりません',
  notFoundBody: 'より短い範囲を選択するか、辞書形を確認してください。',
  nonJapaneseHint: '日本語のテキストを選択または入力してください。',
  dictErrorTitle: 'ローカル辞書を初期化できませんでした',
  noSavedWords: '保存された単語はまだありません。',
  filterAllLevels: '全レベル',
  filterAllTags: '全タグ',
  edit: '編集',
  delete: '削除',
  cancel: 'キャンセル',
  saveChanges: '変更を保存',
  confirmDelete: 'この単語を削除しますか？',
  notesLabel: 'メモ',
  tagsLabel: 'タグ（カンマ区切り）',
  sentenceLabel: '例文',
  sourceLabel: '出典',
  exportJson: 'JSON出力 (v1)',
  importJson: 'JSON読込 (v1)',
  importSkipDuplicates: '重複をスキップ',
  importOverwriteDuplicates: '重複を上書き',
  themeLabel: 'テーマ',
  themeDark: '夜 (Midnight)',
  themeLight: '昼 (Ivory)',
  themeSystem: 'システム',
  localeLabel: '表示言語',
  furiganaLabel: 'ふりがなを表示',
  sinoViToggleLabel: '漢越読みを表示',
  englishToggleLabel: '英語の意味を表示',
  enableOnTab: 'このページでYakouを有効化',
  openManager: '単語帳と設定を開く',
  originSeparationTitle: '拡張機能とWebアプリのストレージ分離',
  originSeparationBody:
    'ブラウザはオリジンごとにIndexedDBを分離します。拡張機能からYakou Studioへ移行するには、JSON (v1) を出力してここで読み込んでください。',
  localOnlyBadge: 'ローカル・オフライン',
  duplicateDetected: 'すでに単語帳に保存されています。',
  navTranslate: '翻訳',
  translateAction: '翻訳',
  explainAction: '文法解説',
  copyAction: 'コピー',
  copiedNotice: 'コピーしました。',
  saveWithTranslation: '文と訳を保存',
  aiGeneratedBadge: 'AI生成',
  cachedBadge: 'キャッシュ',
  fallbackBadge: 'Built-in切替',
  grammarExplanationTitle: '文法ポイント',
  nuanceLabel: 'ニュアンス',
  translationViLabel: 'ベトナム語訳',
  translationEnLabel: '英語訳',
  consentRequiredError: '翻訳設定でGeminiへの送信同意を有効にしてください。',
  modeBuiltIn: 'Built-in（端末内）',
  modeGemini: 'Gemini BYOK',
  modeHybrid: 'Hybrid（Gemini + Built-in予備）',
  navLearn: '学習 (FSRS)',
  studyNow: '学習する',
  showAnswer: '答えを見る',
  againLabel: 'もう一度',
  hardLabel: '難しい',
  goodLabel: '良い',
  easyLabel: '簡単',
  undoReview: '取り消す',
  createDeck: 'デッキ作成',
  addToDeck: 'デッキへ追加',
  dueLabel: '復習待ち',
  newLabel: '新規',
  focusModeLabel: '集中モード',
  exportTsv: 'TSV出力 (Anki)',
  exportCsv: 'CSV出力 (Anki)',
  navReader: '読書',
  readerNatural: '自然読書',
  readerAssisted: '補助読書',
  readerBilingual: '対訳',
  readerChallenge: 'チャレンジ',
  readerMining: '語彙マイニング',
  sendToReader: 'Readerへ送る',
  markKnown: '既知にする',
  markUnknown: '未知にする',
  navManga: '漫画・OCR',
  screenshotOcrAction: 'OCR範囲をキャプチャ',
  ocrHorizontal: '横書き',
  ocrVertical: '縦書き',
  ocrAuto: '自動',
  runOcrAction: 'OCR実行',
  cancelOcrAction: 'OCR中止',
};

export const MESSAGES: Record<Locale, YakouMessages> = {
  vi: VI_MESSAGES,
  en: EN_MESSAGES,
  ja: JA_MESSAGES,
};

export function getMessages(locale: Locale): YakouMessages {
  return MESSAGES[locale] ?? VI_MESSAGES;
}
