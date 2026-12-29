import { useCallback, useEffect, useState, type ChangeEvent } from 'react';
import {
  DEFAULT_YAKOU_SETTINGS,
  getMessages,
  type DictionaryManifest,
  type Locale,
  type ThemePreference,
  type UpdateVocabularyInput,
  type VocabularyItem,
  type YakouSettings,
} from '@yakou/shared-types';
import { buildFuriganaNotation, exportNotesToDelimited } from '@yakou/srs-engine';
import {
  createYakouDatabase,
  deleteVocabulary,
  exportVocabularyBundle,
  getSettings,
  importVocabularyBundle,
  listVocabulary,
  updateSettings,
  updateVocabulary,
} from '@yakou/storage';
import { VocabularyManagerView } from '@yakou/ui';
import { TranslationSettingsPanel } from './TranslationSettingsPanel.js';
import { OcrCapturePanel } from './OcrCapturePanel.js';

type TabId = 'lexicon' | 'ocr' | 'translation' | 'transfer' | 'settings';

function resolveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function OptionsApp() {
  const [db] = useState(() => createYakouDatabase('yakou_extension_db'));
  const [tab, setTab] = useState<TabId>(() => {
    if (typeof location === 'undefined') return 'lexicon';
    if (location.hash === '#translation') return 'translation';
    if (location.hash === '#ocr') return 'ocr';
    return 'lexicon';
  });
  const [settings, setSettings] = useState<YakouSettings>(DEFAULT_YAKOU_SETTINGS);
  const [items, setItems] = useState<VocabularyItem[]>([]);
  const [manifest, setManifest] = useState<DictionaryManifest | null>(null);
  const [importMode, setImportMode] = useState<'skip' | 'overwrite'>('skip');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const t = getMessages(settings.locale);
  const theme = resolveTheme(settings.theme);

  const refresh = useCallback(async () => {
    const [loadedSettings, loadedItems] = await Promise.all([
      getSettings(db),
      listVocabulary(db),
    ]);
    setSettings(loadedSettings);
    setItems(loadedItems);
  }, [db]);

  useEffect(() => {
    void refresh();
    fetch(chrome.runtime.getURL('dictionary/manifest.json'))
      .then((r) => r.json())
      .then((data: DictionaryManifest) => setManifest(data))
      .catch(() => {
        // Manifest optional for options view
      });
  }, [refresh]);

  const handleUpdateVocab = async (id: string, patch: UpdateVocabularyInput) => {
    await updateVocabulary(db, id, patch);
    await refresh();
  };

  const handleDeleteVocab = async (id: string) => {
    await deleteVocabulary(db, id);
    await refresh();
  };

  const handleUpdateSettings = async (patch: Partial<YakouSettings>) => {
    const updated = await updateSettings(db, patch);
    setSettings(updated);
    setStatusMessage('Đã lưu cài đặt.');
    setErrorMessage(null);
  };

  const handleExport = async () => {
    setErrorMessage(null);
    const bundle = await exportVocabularyBundle(db, 'yakou-extension');
    const json = JSON.stringify(bundle, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yakou-extension-vocab-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(`Đã xuất ${bundle.items.length} từ (JSON v1, không chứa khóa bí mật).`);
  };

  const handleExportAnkiTsv = async () => {
    setErrorMessage(null);
    const list = await listVocabulary(db);
    const nowIso = new Date().toISOString();
    const asNotes = list.map((v) => ({
      ...v,
      deckId: 'deck_default',
      furigana: buildFuriganaNotation(v.headword, v.reading),
      createdAt: v.createdAt || nowIso,
      updatedAt: v.updatedAt || nowIso,
    }));
    const tsv = exportNotesToDelimited(asNotes, 'tsv', {
      includeAnkiHeaders: true,
      includeNoteId: true,
    });
    const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yakou-extension-anki-${new Date().toISOString().slice(0, 10)}.tsv`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage(`Đã xuất ${asNotes.length} mục ra TSV tương thích Anki (13 trường, không chứa khóa bí mật).`);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMessage(null);
    setErrorMessage(null);
    const text = await file.text();
    const res = await importVocabularyBundle(db, text, importMode);
    if (!res.ok) {
      setErrorMessage(res.errors.join(' | '));
    } else {
      setStatusMessage(
        `Nhập thành công: +${res.imported} mới, ${res.updated} cập nhật, ${res.skippedDuplicates} bỏ qua trùng.`,
      );
      await refresh();
    }
    e.target.value = '';
  };

  return (
    <div className="yk-root" data-theme={theme} style={{ minHeight: '100vh' }}>
      <div style={{ maxWidth: 920, margin: '0 auto', padding: '28px 20px 60px' }}>
        <header
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: 14,
            paddingBottom: 18,
            borderBottom: '1px solid var(--yk-border)',
            marginBottom: 20,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <span
                className="yk-jp-serif"
                style={{ fontSize: 28, fontWeight: 600, color: 'var(--yk-accent)' }}
              >
                夜行
              </span>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600 }}>Yakou Extension</h1>
              <span className="yk-badge">{t.localOnlyBadge}</span>
            </div>
            <p style={{ margin: '4px 0 0', color: 'var(--yk-text-subtle)', fontSize: 13.5 }}>
              {t.tagline}
            </p>
          </div>
          <nav style={{ display: 'flex', gap: 8 }}>
            {(
              [
                ['lexicon', `${t.navLexicon} (${items.length})`],
                ['ocr', 'OCR'],
                ['translation', t.navTranslate],
                ['transfer', t.navTransfer],
                ['settings', t.navSettings],
              ] as Array<[TabId, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={tab === id ? 'yk-btn yk-btn-primary' : 'yk-btn'}
                onClick={() => {
                  setTab(id);
                  if (id === 'lexicon') void refresh();
                }}
                data-testid={`options-tab-${id}`}
              >
                {label}
              </button>
            ))}
          </nav>
        </header>

        {statusMessage ? (
          <div className="yk-notice" style={{ marginBottom: 14 }}>
            {statusMessage}
          </div>
        ) : null}
        {errorMessage ? (
          <div className="yk-notice yk-notice-error" style={{ marginBottom: 14 }}>
            {errorMessage}
          </div>
        ) : null}

        {tab === 'lexicon' ? (
          <VocabularyManagerView
            items={items}
            locale={settings.locale}
            onUpdate={handleUpdateVocab}
            onDelete={handleDeleteVocab}
          />
        ) : null}

        {tab === 'ocr' ? (
          <OcrCapturePanel db={db} settings={settings} onSaved={refresh} />
        ) : null}

        {tab === 'translation' ? (
          <TranslationSettingsPanel
            settings={settings.translation}
            ocrSettings={settings.ocr}
            locale={settings.locale}
            onUpdate={(translation) => handleUpdateSettings({ translation })}
            onUpdateOcr={(ocr) => handleUpdateSettings({ ocr })}
          />
        ) : null}

        {tab === 'transfer' ? (
          <section className="yk-entry-card" style={{ gap: 14 }}>
            <div className="yk-notice">
              <strong>{t.originSeparationTitle}</strong>
              <div style={{ marginTop: 4 }}>{t.originSeparationBody}</div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
              <button type="button" className="yk-btn yk-btn-primary" onClick={() => void handleExport()}>
                {t.exportJson}
              </button>
              <button
                type="button"
                className="yk-btn"
                onClick={() => void handleExportAnkiTsv()}
                data-testid="ext-export-anki-tsv-btn"
              >
                {t.exportTsv}
              </button>

              <select
                className="yk-select"
                style={{ width: 'auto' }}
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as 'skip' | 'overwrite')}
              >
                <option value="skip">{t.importSkipDuplicates}</option>
                <option value="overwrite">{t.importOverwriteDuplicates}</option>
              </select>

              <label className="yk-btn" style={{ cursor: 'pointer' }}>
                {t.importJson}
                <input
                  type="file"
                  accept="application/json,.json"
                  style={{ display: 'none' }}
                  onChange={(e) => void handleImportFile(e)}
                />
              </label>
            </div>
          </section>
        ) : null}

        {tab === 'settings' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <section className="yk-entry-card" style={{ gap: 12 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Giao diện &amp; Hiển thị</h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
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
                  >
                    <option value="vi">Tiếng Việt</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                  </select>
                </label>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13.5 }}>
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
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={settings.captureSentenceByDefault}
                    onChange={(e) =>
                      void handleUpdateSettings({ captureSentenceByDefault: e.target.checked })
                    }
                  />
                  {t.includeSentence} (mặc định khi mở popup)
                </label>
              </div>
            </section>

            {manifest ? (
              <section className="yk-entry-card" style={{ gap: 8 }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>Dữ liệu từ điển cục bộ</h2>
                <div style={{ fontSize: 13, color: 'var(--yk-text-muted)' }}>
                  Chế độ gói: <strong>{manifest.mode}</strong> · Mục từ:{' '}
                  <strong>{manifest.counts.entries.toLocaleString()}</strong> (có nghĩa Việt:{' '}
                  <strong>{manifest.counts.withViMeanings.toLocaleString()}</strong>) · Kanji:{' '}
                  <strong>{manifest.counts.kanji.toLocaleString()}</strong> (có Hán Việt:{' '}
                  <strong>{manifest.counts.kanjiWithSinoVi.toLocaleString()}</strong>)
                </div>
                <div style={{ fontSize: 12, color: 'var(--yk-text-subtle)' }}>
                  Nguồn dữ liệu bên thứ ba:
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {manifest.attributions.map((a) => (
                      <li key={a.name}>
                        {a.name} — {a.author} ({a.license})
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            ) : null}

            <section className="yk-entry-card" style={{ gap: 6 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Dịch thuật lai (Phase 2)</h2>
              <div style={{ fontSize: 13, color: 'var(--yk-text-muted)' }}>
                Cấu hình <strong>Chrome Built-in Translator</strong>,{' '}
                <strong>Gemini BYOK (session-only)</strong>, và <strong>Hybrid</strong> tại tab{' '}
                <button
                  type="button"
                  className="yk-btn yk-btn-sm"
                  onClick={() => setTab('translation')}
                >
                  {t.navTranslate}
                </button>
                .
              </div>
            </section>
          </div>
        ) : null}
      </div>
    </div>
  );
}
