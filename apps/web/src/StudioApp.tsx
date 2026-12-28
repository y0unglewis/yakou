import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_YAKOU_SETTINGS,
  getMessages,
  type CreateVocabularyInput,
  type DictionaryManifest,
  type Locale,
  type LookupResponse,
  type ThemePreference,
  type UpdateVocabularyInput,
  type VocabularyItem,
  type YakouSettings,
} from '@yakou/shared-types';
import {
  createYakouDatabase,
  deleteVocabulary,
  exportVocabularyBundle,
  getSettings,
  importVocabularyBundle,
  listVocabulary,
  saveVocabulary,
  updateSettings,
  updateVocabulary,
} from '@yakou/storage';
import { DictionaryResultView, VocabularyManagerView, makeCandidateKey } from '@yakou/ui';
import { TranslateWorkspace } from './TranslateWorkspace.js';

type StudioTab = 'dictionary' | 'translate' | 'lexicon' | 'transfer' | 'settings';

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
  const [importMode, setImportMode] = useState<'skip' | 'overwrite'>('skip');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const t = getMessages(settings.locale);
  const theme = resolveTheme(settings.theme);

  const savedKeys = useMemo(
    () => new Set(items.map((item) => makeCandidateKey(item.headword, item.reading))),
    [items],
  );

  const refreshLexicon = useCallback(async () => {
    const list = await listVocabulary(dbRef.current);
    setItems(list);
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

  const handleExport = async () => {
    setErrorMsg(null);
    const bundle = await exportVocabularyBundle(dbRef.current, 'yakou-web');
    const json = JSON.stringify(bundle, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yakou-studio-vocab-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice(`Đã xuất ${bundle.items.length} từ (JSON v1).`);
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
    <div className="yk-root yk-studio-shell" data-theme={theme}>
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

            <VocabularyManagerView
              items={items}
              locale={settings.locale}
              onUpdate={handleUpdateVocab}
              onDelete={handleDeleteVocab}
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
                  <span className="yk-badge" style={{ width: 'fit-content' }}>
                    Phase 2 · Dự kiến
                  </span>
                  <div className="yk-provenance">
                    Chrome Built-in Translator, Gemini BYOK và chế độ Hybrid.
                  </div>
                </div>
                <div className="yk-entry-card">
                  <strong>Yakou Reader &amp; Manga</strong>
                  <span className="yk-badge" style={{ width: 'fit-content' }}>
                    Phase 3–4 · Dự kiến
                  </span>
                  <div className="yk-provenance">Đọc TXT/EPUB và nhận diện chữ Nhật (OCR) trên manga.</div>
                </div>
                <div className="yk-entry-card">
                  <strong>Yakou Learn (FSRS)</strong>
                  <span className="yk-badge" style={{ width: 'fit-content' }}>
                    Phase 5 · Dự kiến
                  </span>
                  <div className="yk-provenance">Ôn tập lặp lại ngắt quãng với thuật toán FSRS cục bộ.</div>
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
