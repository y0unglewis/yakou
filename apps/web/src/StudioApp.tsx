import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  ANKI_FIELD_NAMES,
  DEFAULT_YAKOU_SETTINGS,
  getMessages,
  type CreateVocabularyInput,
  type DictionaryManifest,
  type Locale,
  type LookupResponse,
  type SrsCard,
  type SrsDeck,
  type SrsNote,
  type SrsReviewLog,
  type ThemePreference,
  type UpdateVocabularyInput,
  type VocabularyItem,
  type YakouSettings,
} from '@yakou/shared-types';
import {
  APKG_INTEROP_STATUS,
  buildStudyQueue,
  exportNotesToDelimited,
  getYakouAnkiCardTemplate,
  parseDelimitedNotes,
} from '@yakou/srs-engine';
import {
  addVocabularyToDeck,
  createYakouDatabase,
  DEFAULT_DECK_ID,
  deleteVocabulary,
  exportLearningBackup,
  exportVocabularyBundle,
  getSettings,
  importDelimitedNotesToDeck,
  importLearningBackup,
  importVocabularyBundle,
  listDecks,
  listReviewLogs,
  listSrsCards,
  listSrsNotes,
  listVocabulary,
  saveVocabulary,
  updateSettings,
  updateVocabulary,
} from '@yakou/storage';
import { DictionaryResultView, VocabularyManagerView, makeCandidateKey } from '@yakou/ui';

const TranslateWorkspace = lazy(() =>
  import('./TranslateWorkspace.js').then((m) => ({ default: m.TranslateWorkspace })),
);
const LearnWorkspace = lazy(() =>
  import('./LearnWorkspace.js').then((m) => ({ default: m.LearnWorkspace })),
);
const ReaderWorkspace = lazy(() =>
  import('./ReaderWorkspace.js').then((m) => ({ default: m.ReaderWorkspace })),
);
const MangaWorkspace = lazy(() =>
  import('./MangaWorkspace.js').then((m) => ({ default: m.MangaWorkspace })),
);

type StudioTab =
  | 'dictionary'
  | 'translate'
  | 'reader'
  | 'manga'
  | 'learn'
  | 'lexicon'
  | 'transfer'
  | 'settings';

const SAMPLE_QUERIES = ['諦める', '食べませんでした', '相変わらず', '美しくなかった', '夜行'];

function resolveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function StudioApp() {
  const dbRef = useRef(createYakouDatabase('yakou_web_db'));
  const dictRef = useRef(
    new ShardedDictionaryEngine({
      loadJson: async (relPath: string) => {
        const res = await fetch(`/dictionary/${relPath}`);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading /dictionary/${relPath}`);
        }
        return res.json();
      },
      loadBinary: async (relPath: string) => {
        const res = await fetch(`/dictionary/${relPath}`);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading /dictionary/${relPath}`);
        }
        return new Uint8Array(await res.arrayBuffer());
      },
      maxVocabShards: 24,
      maxKanjiShards: 8,
    }),
  );

  const [tab, setTab] = useState<StudioTab>('dictionary');
  const [settings, setSettings] = useState<YakouSettings>(DEFAULT_YAKOU_SETTINGS);
  const [manifest, setManifest] = useState<DictionaryManifest | null>(null);
  const [dictError, setDictError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [decks, setDecks] = useState<SrsDeck[]>([]);
  const [srsNotes, setSrsNotes] = useState<SrsNote[]>([]);
  const [srsCards, setSrsCards] = useState<SrsCard[]>([]);
  const [reviewLogs, setReviewLogs] = useState<SrsReviewLog[]>([]);
  const [selectedDeckId, setSelectedDeckId] = useState<string>(DEFAULT_DECK_ID);
  const [focusMode, setFocusMode] = useState(false);

  const [importMode, setImportMode] = useState<'skip' | 'overwrite'>('skip');
  const [delimitedFormat, setDelimitedFormat] = useState<'tsv' | 'csv'>('tsv');
  const [delimitedRaw, setDelimitedRaw] = useState<string>('');
  const [detectedHeaders, setDetectedHeaders] = useState<string[]>([]);
  const [fieldMap, setFieldMap] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const t = getMessages(settings.locale);
  const theme = resolveTheme(settings.theme);

  const savedKeys = useMemo(
    () => new Set(items.map((item) => makeCandidateKey(item.headword, item.reading))),
    [items],
  );

  const totalDueCount = useMemo(() => {
    const now = new Date();
    return decks.reduce((sum, d) => {
      if (d.parentId) return sum;
      return (
        sum +
        buildStudyQueue({
          cards: srsCards,
          deck: d,
          allDecks: decks,
          reviewLogsToday: reviewLogs,
          now,
        }).queue.length
      );
    }, 0);
  }, [decks, srsCards, reviewLogs]);

  const refreshLexicon = useCallback(async () => {
    const [list, deckList, noteList, cardList, logList] = await Promise.all([
      listVocabulary(dbRef.current),
      listDecks(dbRef.current),
      listSrsNotes(dbRef.current),
      listSrsCards(dbRef.current),
      listReviewLogs(dbRef.current, { limit: 500 }),
    ]);
    setItems(list);
    setDecks(deckList);
    setSrsNotes(noteList);
    setSrsCards(cardList);
    setReviewLogs(logList);
  }, []);

  useEffect(() => {
    void getSettings(dbRef.current).then(setSettings);
    void refreshLexicon();
    void dictRef.current
      .init()
      .then((m) => setManifest(m))
      .catch((err) => setDictError(err instanceof Error ? err.message : String(err)));
  }, [refreshLexicon]);

  const runLookup = useCallback(async (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    setLookingUp(true);
    setNotice(null);
    setErrorMsg(null);
    const res = await dictRef.current.lookup(clean, { limit: 6 });
    setLookupRes(res);
    setLookingUp(false);
  }, []);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runLookup(query);
  };

  const handleSaveCandidate = async (input: CreateVocabularyInput) => {
    const res = await saveVocabulary(dbRef.current, input);
    await refreshLexicon();
    setNotice(res.duplicate ? t.duplicateDetected : `✓ ${t.savedWord}: ${res.item.headword}`);
  };

  const handleUpdateVocab = async (id: string, patch: UpdateVocabularyInput) => {
    await updateVocabulary(dbRef.current, id, patch);
    await refreshLexicon();
    setNotice('Đã cập nhật từ vựng.');
  };

  const handleDeleteVocab = async (id: string) => {
    await deleteVocabulary(dbRef.current, id);
    await refreshLexicon();
    setNotice('Đã xóa từ vựng.');
  };

  const handleUpdateSettings = async (patch: Partial<YakouSettings>) => {
    const updated = await updateSettings(dbRef.current, patch);
    setSettings(updated);
    setNotice('Đã lưu cài đặt.');
  };

  const downloadBlob = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    setErrorMsg(null);
    const bundle = await exportVocabularyBundle(dbRef.current, 'yakou-web');
    downloadBlob(
      JSON.stringify(bundle, null, 2),
      `yakou-studio-vocab-${new Date().toISOString().slice(0, 10)}.json`,
      'application/json',
    );
    setNotice(`Đã xuất ${bundle.items.length} từ (JSON v1).`);
  };

  const handleExportLearningBackup = async () => {
    setErrorMsg(null);
    const backup = await exportLearningBackup(dbRef.current, 'yakou-web');
    downloadBlob(
      JSON.stringify(backup, null, 2),
      `yakou-learning-backup-${new Date().toISOString().slice(0, 10)}.json`,
      'application/json',
    );
    setNotice(
      `Đã xuất bản sao lưu học tập (${backup.decks.length} bộ thẻ, ${backup.notes.length} ghi chú, ${backup.cards.length} thẻ, ${backup.reviewLogs.length} lượt ôn).`,
    );
  };

  const handleImportLearningBackupFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setNotice(null);
    setErrorMsg(null);
    const res = await importLearningBackup(dbRef.current, await file.text(), importMode);
    if (!res.ok) {
      setErrorMsg(res.errors.join(' | '));
    } else {
      await refreshLexicon();
      setNotice(
        `Khôi phục học tập thành công: ${res.importedDecks} bộ, ${res.importedNotes} ghi chú, ${res.importedCards} thẻ, ${res.importedLogs} lịch sử.`,
      );
    }
    e.target.value = '';
  };

  const handleExportAnki = (format: 'tsv' | 'csv') => {
    setErrorMsg(null);
    const text = exportNotesToDelimited(srsNotes, format, {
      includeAnkiHeaders: format === 'tsv',
      includeNoteId: true,
    });
    downloadBlob(
      text,
      `yakou-anki-${new Date().toISOString().slice(0, 10)}.${format}`,
      format === 'tsv' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8',
    );
    setNotice(`Đã xuất ${srsNotes.length} ghi chú ra ${format.toUpperCase()} tương thích Anki (13 trường).`);
  };

  const handleSelectDelimitedFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    const text = await file.text();
    const detectedFmt: 'tsv' | 'csv' = file.name.toLowerCase().endsWith('.csv') ? 'csv' : 'tsv';
    setDelimitedFormat(detectedFmt);
    setDelimitedRaw(text);
    const preview = parseDelimitedNotes(text, detectedFmt === 'tsv' ? '\t' : ',');
    setDetectedHeaders(preview.detectedHeaders);
    const initialMap: Record<string, string> = {};
    for (const h of preview.detectedHeaders) {
      initialMap[h] = (ANKI_FIELD_NAMES as readonly string[]).includes(h) || h === 'YakouNoteId' ? h : '__ignore__';
    }
    setFieldMap(initialMap);
    e.target.value = '';
  };

  const handleConfirmDelimitedImport = async () => {
    if (!delimitedRaw) return;
    setErrorMsg(null);
    const res = await importDelimitedNotesToDeck(
      dbRef.current,
      delimitedRaw,
      delimitedFormat,
      selectedDeckId,
      { mode: importMode, fieldMap },
    );
    if (!res.ok) {
      setErrorMsg(res.errors.join(' | '));
      return;
    }
    setDelimitedRaw('');
    setDetectedHeaders([]);
    await refreshLexicon();
    setNotice(
      `Nhập ${delimitedFormat.toUpperCase()} thành công: +${res.importedNotes} mới, ${res.updatedNotes} cập nhật, ${res.skippedDuplicates} bỏ qua, +${res.createdCards} thẻ.`,
    );
  };

  const handleAddSingleToDeck = async (item: VocabularyItem) => {
    setErrorMsg(null);
    const res = await addVocabularyToDeck(dbRef.current, [item.id], selectedDeckId);
    await refreshLexicon();
    setNotice(
      `Đã thêm "${item.headword}" vào bộ thẻ (+${res.createdCards} thẻ mới, bỏ qua ${res.skippedIneligible} loại thẻ thiếu dữ liệu).`,
    );
  };

  const handleBulkAddToDeck = async () => {
    if (items.length === 0) return;
    setErrorMsg(null);
    const res = await addVocabularyToDeck(
      dbRef.current,
      items.map((i) => i.id),
      selectedDeckId,
    );
    await refreshLexicon();
    setNotice(
      `Đã thêm hàng loạt: +${res.addedNotes} ghi chú mới, ${res.existingNotes} đã có, +${res.createdCards} thẻ FSRS.`,
    );
  };

  const processImportText = async (text: string) => {
    setNotice(null);
    setErrorMsg(null);
    const res = await importVocabularyBundle(dbRef.current, text, importMode);
    if (!res.ok) {
      setErrorMsg(res.errors.join(' | '));
      return;
    }
    await refreshLexicon();
    setNotice(
      `Nhập thành công: +${res.imported} mới, ${res.updated} cập nhật, ${res.skippedDuplicates} bỏ qua trùng.`,
    );
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processImportText(await file.text());
    e.target.value = '';
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    await processImportText(await file.text());
  };

  return (
    <div className={focusMode ? 'yk-root yk-studio-shell is-focus-mode' : 'yk-root yk-studio-shell'} data-theme={theme}>
      <aside className="yk-studio-nav">
        <div className="yk-studio-brand">
          <div className="yk-studio-brand-mark">
            <span className="yk-studio-kanji yk-jp-serif">夜行</span>
            <span className="yk-studio-wordmark">Yakou</span>
          </div>
          <div className="yk-studio-tagline">{t.tagline}</div>
        </div>

        <nav className="yk-studio-menu" aria-label="Primary">
          <button
            type="button"
            className={tab === 'dictionary' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('dictionary')}
            data-testid="nav-dictionary"
          >
            <span>{t.navDictionary}</span>
          </button>
          <button
            type="button"
            className={tab === 'translate' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('translate')}
            data-testid="nav-translate"
          >
            <span>{t.navTranslate}</span>
          </button>
          <button
            type="button"
            className={tab === 'reader' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('reader')}
            data-testid="nav-reader"
          >
            <span>{t.navReader}</span>
          </button>
          <button
            type="button"
            className={tab === 'manga' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('manga')}
            data-testid="nav-manga"
          >
            <span>{t.navManga}</span>
          </button>
          <button
            type="button"
            className={tab === 'learn' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('learn')}
            data-testid="nav-learn"
          >
            <span>{t.navLearn}</span>
            <span className="yk-badge">{totalDueCount}</span>
          </button>
          <button
            type="button"
            className={tab === 'lexicon' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('lexicon')}
            data-testid="nav-lexicon"
          >
            <span>{t.navLexicon}</span>
            <span className="yk-badge">{items.length}</span>
          </button>
          <button
            type="button"
            className={tab === 'transfer' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('transfer')}
            data-testid="nav-transfer"
          >
            <span>{t.navTransfer}</span>
          </button>
          <button
            type="button"
            className={tab === 'settings' ? 'yk-studio-nav-btn is-active' : 'yk-studio-nav-btn'}
            onClick={() => setTab('settings')}
            data-testid="nav-settings"
          >
            <span>{t.navSettings}</span>
          </button>
        </nav>

        <div className="yk-studio-footer-meta">
          <span className="yk-badge" style={{ width: 'fit-content' }}>
            {t.localOnlyBadge}
          </span>
          {manifest ? (
            <div>
              {manifest.counts.entries.toLocaleString()} từ ·{' '}
              {manifest.counts.kanji.toLocaleString()} Kanji ({manifest.mode})
            </div>
          ) : dictError ? (
            <div style={{ color: 'var(--yk-danger)' }}>Lỗi tải manifest</div>
          ) : (
            <div>Đang khởi tạo...</div>
          )}
        </div>
      </aside>

      <main className="yk-studio-main">
        {notice ? (
          <div className="yk-notice" style={{ marginBottom: 14 }} data-testid="studio-notice">
            {notice}
          </div>
        ) : null}
        {errorMsg ? (
          <div
            className="yk-notice yk-notice-error"
            style={{ marginBottom: 14 }}
            data-testid="studio-error"
          >
            {errorMsg}
          </div>
        ) : null}

        {tab === 'dictionary' ? (
          <section>
            <header className="yk-studio-page-header">
              <h1 className="yk-studio-page-title">{t.navDictionary}</h1>
              <p className="yk-studio-page-sub">
                Tra cứu ngoại tuyến, tách hình thái học, Furigana &amp; âm Hán Việt — không cần API.
              </p>
            </header>

            <form onSubmit={handleSearchSubmit} className="yk-studio-search-row">
              <input
                type="search"
                className="yk-input yk-jp"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.searchPlaceholder}
                data-testid="studio-search-input"
              />
              <button
                type="submit"
                className="yk-btn yk-btn-primary"
                disabled={lookingUp}
                data-testid="studio-search-btn"
              >
                {t.searchButton}
              </button>
            </form>

            <div className="yk-studio-examples">
              <span>Thử nhanh:</span>
              {SAMPLE_QUERIES.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  className="yk-btn yk-btn-sm yk-jp"
                  onClick={() => {
                    setQuery(sample);
                    void runLookup(sample);
                  }}
                >
                  {sample}
                </button>
              ))}
            </div>

            {dictError ? (
              <div className="yk-notice yk-notice-error">
                <strong>{t.dictErrorTitle}</strong>
                <div>{dictError}</div>
              </div>
            ) : lookingUp ? (
              <div className="yk-empty-state">Đang tra từ điển cục bộ...</div>
            ) : lookupRes ? (
              <DictionaryResultView
                response={lookupRes}
                locale={settings.locale}
                showFurigana={settings.showFurigana}
                showSinoVi={settings.showSinoVi}
                showEnglish={settings.showEnglish}
                savedKeys={savedKeys}
                onSaveCandidate={handleSaveCandidate}
                onSelectToken={(surface) => {
                  setQuery(surface);
                  void runLookup(surface);
                }}
              />
            ) : (
              <div className="yk-empty-state">
                <strong>Sẵn sàng tra cứu ngoại tuyến</strong>
                <span>
                  Nhập một từ (kể cả dạng chia như <em>食べませんでした</em>, <em>美しくなかった</em>)
                  hoặc dán một câu tiếng Nhật để phân tách.
                </span>
              </div>
            )}
          </section>
        ) : null}

        <Suspense fallback={<div className="yk-empty-state">Đang tải không gian làm việc...</div>}>
          {tab === 'translate' ? (
            <TranslateWorkspace
              locale={settings.locale}
              showFurigana={settings.showFurigana}
              showSinoVi={settings.showSinoVi}
              showEnglish={settings.showEnglish}
              savedKeys={savedKeys}
              onLookup={(val) => dictRef.current.lookup(val, { limit: 6 })}
              onSave={handleSaveCandidate}
            />
          ) : null}

          {tab === 'reader' ? (
            <ReaderWorkspace
              db={dbRef.current}
              dictEngine={dictRef.current}
              locale={settings.locale}
              vocabulary={items}
              srsNotes={srsNotes}
              srsCards={srsCards}
              decks={decks}
              selectedDeckId={selectedDeckId}
              onSelectDeckId={setSelectedDeckId}
              focusMode={focusMode}
              onToggleFocusMode={setFocusMode}
              onRefreshAll={refreshLexicon}
              onNotice={(msg) => {
                setErrorMsg(null);
                setNotice(msg);
              }}
              onError={(msg) => {
                setNotice(null);
                setErrorMsg(msg);
              }}
            />
          ) : null}

          {tab === 'manga' ? (
            <MangaWorkspace
              db={dbRef.current}
              dictEngine={dictRef.current}
              locale={settings.locale}
              decks={decks}
              selectedDeckId={selectedDeckId}
              onSelectDeckId={setSelectedDeckId}
              savedKeys={savedKeys}
              onRefreshAll={refreshLexicon}
              onNotice={(msg) => {
                setErrorMsg(null);
                setNotice(msg);
              }}
              onError={(msg) => {
                setNotice(null);
                setErrorMsg(msg);
              }}
            />
          ) : null}

          {tab === 'learn' ? (
            <LearnWorkspace
              db={dbRef.current}
              locale={settings.locale}
              decks={decks}
              notes={srsNotes}
              cards={srsCards}
              reviewLogs={reviewLogs}
              focusMode={focusMode}
              onToggleFocusMode={setFocusMode}
              onRefresh={refreshLexicon}
              onNotice={(msg) => {
                setErrorMsg(null);
                setNotice(msg);
              }}
              onError={(msg) => {
                setNotice(null);
                setErrorMsg(msg);
              }}
            />
          ) : null}
        </Suspense>

        {tab === 'lexicon' ? (
          <section>
            <header className="yk-studio-page-header">
              <h1 className="yk-studio-page-title">
                {t.navLexicon} ({items.length})
              </h1>
              <p className="yk-studio-page-sub">
                Lưu trữ cục bộ trong IndexedDB của trình duyệt, tự động chống trùng lặp.
              </p>
            </header>

            <div
              className="yk-entry-card"
              style={{ marginBottom: 14, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
            >
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="yk-meaning-label">Bộ thẻ đích:</span>
                <select
                  className="yk-select"
                  style={{ width: 'auto' }}
                  value={selectedDeckId}
                  onChange={(e) => setSelectedDeckId(e.target.value)}
                  data-testid="lexicon-deck-select"
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="yk-btn yk-btn-primary yk-btn-sm"
                disabled={items.length === 0}
                onClick={() => void handleBulkAddToDeck()}
                data-testid="bulk-add-to-deck-btn"
              >
                Thêm tất cả ({items.length}) vào bộ thẻ
              </button>
            </div>

            <VocabularyManagerView
              items={items}
              locale={settings.locale}
              onUpdate={handleUpdateVocab}
              onDelete={handleDeleteVocab}
              onAddToDeck={handleAddSingleToDeck}
            />
          </section>
        ) : null}

        {tab === 'transfer' ? (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <header className="yk-studio-page-header" style={{ marginBottom: 4 }}>
              <h1 className="yk-studio-page-title">{t.navTransfer}</h1>
              <p className="yk-studio-page-sub">
                Định dạng JSON có phiên bản (`schemaVersion: 1`), không chứa khóa API hay dữ liệu ẩn.
              </p>
            </header>

            <div className="yk-notice">
              <strong>{t.originSeparationTitle}</strong>
              <div style={{ marginTop: 4 }}>{t.originSeparationBody}</div>
            </div>

            <div
              className="yk-studio-dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => void handleDrop(e)}
            >
              <div>Kéo thả tệp JSON xuất từ Yakou Extension vào đây, hoặc chọn tệp.</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
                <select
                  className="yk-select"
                  style={{ width: 'auto' }}
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as 'skip' | 'overwrite')}
                  aria-label="Duplicate import mode"
                >
                  <option value="skip">{t.importSkipDuplicates}</option>
                  <option value="overwrite">{t.importOverwriteDuplicates}</option>
                </select>
                <label className="yk-btn yk-btn-primary" style={{ cursor: 'pointer' }}>
                  {t.importJson}
                  <input
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportFile(e)}
                    data-testid="import-file-input"
                  />
                </label>
                <button
                  type="button"
                  className="yk-btn"
                  onClick={() => void handleExport()}
                  data-testid="export-json-btn"
                >
                  {t.exportJson}
                </button>
              </div>
            </div>

            <div className="yk-entry-card" style={{ gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Sao lưu học tập FSRS (JSON v1)</h2>
              <div className="yk-provenance">
                Bao gồm bộ thẻ, ghi chú, thẻ FSRS và lịch sử ôn tập. Không bao giờ xuất khóa API hay cài đặt bí mật.
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button
                  type="button"
                  className="yk-btn yk-btn-primary"
                  onClick={() => void handleExportLearningBackup()}
                  data-testid="export-learning-backup-btn"
                >
                  Xuất sao lưu FSRS (JSON)
                </button>
                <label className="yk-btn" style={{ cursor: 'pointer' }}>
                  Khôi phục sao lưu FSRS (JSON)
                  <input
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportLearningBackupFile(e)}
                    data-testid="import-learning-backup-input"
                  />
                </label>
              </div>
            </div>

            <div className="yk-entry-card" style={{ gap: 10 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Tương thích Anki (TSV / CSV &amp; Mẫu thẻ Yakou)</h2>
              <div className="yk-provenance">
                13 trường chuẩn: {ANKI_FIELD_NAMES.join(', ')} (+ YakouNoteId để chống trùng lặp).
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <button
                  type="button"
                  className="yk-btn yk-btn-primary"
                  onClick={() => handleExportAnki('tsv')}
                  data-testid="export-anki-tsv-btn"
                >
                  {t.exportTsv}
                </button>
                <button
                  type="button"
                  className="yk-btn"
                  onClick={() => handleExportAnki('csv')}
                  data-testid="export-anki-csv-btn"
                >
                  {t.exportCsv}
                </button>
                <button
                  type="button"
                  className="yk-btn"
                  onClick={() => {
                    const tpl = getYakouAnkiCardTemplate();
                    downloadBlob(
                      `/* ${tpl.name} */\n\n<!-- FRONT -->\n${tpl.frontHtml}\n\n<!-- BACK -->\n${tpl.backHtml}\n\n/* CSS */\n${tpl.css}\n`,
                      'yakou-anki-template.txt',
                      'text/plain;charset=utf-8',
                    );
                    setNotice('Đã tải xuống mẫu thẻ HTML/CSS Yakou cho Anki.');
                  }}
                >
                  Tải mẫu thẻ Anki
                </button>
                <label className="yk-btn" style={{ cursor: 'pointer' }}>
                  Nhập TSV / CSV
                  <input
                    type="file"
                    accept=".tsv,.csv,text/tab-separated-values,text/csv"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleSelectDelimitedFile(e)}
                    data-testid="import-delimited-input"
                  />
                </label>
              </div>

              {detectedHeaders.length > 0 ? (
                <div className="yk-example-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>Ánh xạ cột ({delimitedFormat.toUpperCase()}) vào bộ thẻ:</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
                    {detectedHeaders.map((h) => (
                      <label key={h} style={{ fontSize: 12 }}>
                        <div>{h}</div>
                        <select
                          className="yk-select"
                          style={{ padding: '4px 6px', fontSize: 12 }}
                          value={fieldMap[h] ?? '__ignore__'}
                          onChange={(e) => setFieldMap((prev) => ({ ...prev, [h]: e.target.value }))}
                        >
                          <option value="__ignore__">(Bỏ qua)</option>
                          {ANKI_FIELD_NAMES.map((f) => (
                            <option key={f} value={f}>{f}</option>
                          ))}
                          <option value="YakouNoteId">YakouNoteId</option>
                        </select>
                      </label>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <select
                      className="yk-select"
                      style={{ width: 'auto' }}
                      value={selectedDeckId}
                      onChange={(e) => setSelectedDeckId(e.target.value)}
                    >
                      {decks.map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="yk-btn yk-btn-primary yk-btn-sm"
                      onClick={() => void handleConfirmDelimitedImport()}
                    >
                      Xác nhận nhập
                    </button>
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      onClick={() => {
                        setDelimitedRaw('');
                        setDetectedHeaders([]);
                      }}
                    >
                      {t.cancel}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="yk-notice" style={{ fontSize: 12 }}>
                <strong>Trạng thái APKG:</strong> {APKG_INTEROP_STATUS.reason}
              </div>
            </div>
          </section>
        ) : null}

        {tab === 'settings' ? (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <header className="yk-studio-page-header" style={{ marginBottom: 4 }}>
              <h1 className="yk-studio-page-title">{t.navSettings}</h1>
              <p className="yk-studio-page-sub">
                Tùy chỉnh giao diện, ngôn ngữ, xem thống kê dữ liệu và lộ trình phát triển.
              </p>
            </header>

            <div className="yk-entry-card" style={{ gap: 14 }}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: 12,
                }}
              >
                <label>
                  <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
                    {t.themeLabel}
                  </div>
                  <select
                    className="yk-select"
                    value={settings.theme}
                    onChange={(e) =>
                      void handleUpdateSettings({ theme: e.target.value as ThemePreference })
                    }
                    data-testid="theme-select"
                  >
                    <option value="dark">{t.themeDark}</option>
                    <option value="light">{t.themeLight}</option>
                    <option value="system">{t.themeSystem}</option>
                  </select>
                </label>

                <label>
                  <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
                    {t.localeLabel}
                  </div>
                  <select
                    className="yk-select"
                    value={settings.locale}
                    onChange={(e) => void handleUpdateSettings({ locale: e.target.value as Locale })}
                    data-testid="locale-select"
                  >
                    <option value="vi">Tiếng Việt</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: 13.5 }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.showFurigana}
                    onChange={(e) => void handleUpdateSettings({ showFurigana: e.target.checked })}
                  />
                  {t.furiganaLabel}
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.showSinoVi}
                    onChange={(e) => void handleUpdateSettings({ showSinoVi: e.target.checked })}
                  />
                  {t.sinoViToggleLabel}
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.showEnglish}
                    onChange={(e) => void handleUpdateSettings({ showEnglish: e.target.checked })}
                  />
                  {t.englishToggleLabel}
                </label>
              </div>
            </div>

            {manifest ? (
              <div className="yk-entry-card" style={{ gap: 8 }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>Thông tin gói từ điển &amp; Bản quyền dữ liệu</h2>
                <div style={{ fontSize: 13, color: 'var(--yk-text-muted)' }}>
                  Chế độ: <strong>{manifest.mode}</strong> · Mục từ:{' '}
                  <strong>{manifest.counts.entries.toLocaleString()}</strong> (có nghĩa Việt:{' '}
                  <strong>{manifest.counts.withViMeanings.toLocaleString()}</strong>) · Kanji:{' '}
                  <strong>{manifest.counts.kanji.toLocaleString()}</strong> (có Hán Việt:{' '}
                  <strong>{manifest.counts.kanjiWithSinoVi.toLocaleString()}</strong>)
                </div>
                <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--yk-text-subtle)' }}>
                  {manifest.attributions.map((a) => (
                    <li key={a.name}>
                      <strong>{a.name}</strong> — {a.author} ({a.license})
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div>
              <h2 style={{ margin: '6px 0 10px', fontSize: 16 }}>Lộ trình hệ sinh thái Yakou</h2>
              <div className="yk-studio-roadmap-grid">
                <div className="yk-entry-card">
                  <strong>Yakou Extension &amp; Dictionary</strong>
                  <span className="yk-badge yk-badge-saved" style={{ width: 'fit-content' }}>
                    Phase 1 · Hoàn tất
                  </span>
                  <div className="yk-provenance">
                    Tra từ cục bộ, tách biến thể, Furigana, Hán Việt, lưu từ &amp; JSON v1.
                  </div>
                </div>
                <div className="yk-entry-card">
                  <strong>Contextual Translation</strong>
                  <span className="yk-badge yk-badge-saved" style={{ width: 'fit-content' }}>
                    Phase 2.1 · Hoàn tất
                  </span>
                  <div className="yk-provenance">
                    Chrome Built-in Translator, Gemini BYOK và chế độ Hybrid.
                  </div>
                </div>
                <div className="yk-entry-card">
                  <strong>Yakou Learn (FSRS)</strong>
                  <span className="yk-badge yk-badge-saved" style={{ width: 'fit-content' }}>
                    Phase 3 · Hoàn tất
                  </span>
                  <div className="yk-provenance">Ôn tập lặp lại ngắt quãng với thuật toán FSRS cục bộ &amp; xuất TSV/CSV Anki.</div>
                </div>
                <div className="yk-entry-card">
                  <strong>Yakou Reader</strong>
                  <span className="yk-badge yk-badge-saved" style={{ width: 'fit-content' }}>
                    Phase 4 · Hoàn tất
                  </span>
                  <div className="yk-provenance">Đọc văn bản, TXT &amp; EPUB (không DRM), Furigana thích ứng, Tategaki &amp; khai thác câu.</div>
                </div>
                <div className="yk-entry-card">
                  <strong>Yakou Manga (OCR)</strong>
                  <span className="yk-badge yk-badge-saved" style={{ width: 'fit-content' }}>
                    Phase 5 · Hoàn tất
                  </span>
                  <div className="yk-provenance">Nhận diện chữ Nhật (OCR) ngang/dọc cục bộ trên ảnh và vùng chụp màn hình bằng Tesseract.js.</div>
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
