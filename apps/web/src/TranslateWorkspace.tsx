import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getMessages,
  type CreateVocabularyInput,
  type Locale,
  type LookupResponse,
  type PairAvailabilityMap,
  type TranslationResult,
  type TranslationTargetLanguage,
} from '@yakou/shared-types';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';
import { DictionaryResultView } from '@yakou/ui';

export interface TranslateWorkspaceProps {
  locale: Locale;
  showFurigana: boolean;
  showSinoVi: boolean;
  showEnglish: boolean;
  savedKeys: ReadonlySet<string>;
  onLookup: (text: string) => Promise<LookupResponse>;
  onSave: (input: CreateVocabularyInput) => Promise<void>;
}

/**
 * Yakou Studio Translation Workspace.
 *
 * Uses Chrome Built-in Translator (on-device) ONLY.
 * Public website intentionally has NO Gemini API key input or external credential storage.
 */
export function TranslateWorkspace({
  locale,
  showFurigana,
  showSinoVi,
  showEnglish,
  savedKeys,
  onLookup,
  onSave,
}: TranslateWorkspaceProps) {
  const t = getMessages(locale);
  const providerRef = useRef(new ChromeBuiltInProvider());
  const abortRef = useRef<AbortController | null>(null);

  const [text, setText] = useState('');
  const [targets, setTargets] = useState<TranslationTargetLanguage[]>(['vi', 'en']);
  const [availability, setAvailability] = useState<PairAvailabilityMap | null>(null);
  const [downloadPct, setDownloadPct] = useState<Record<string, number>>({});
  const [translating, setTranslating] = useState(false);
  const [result, setResult] = useState<TranslationResult | null>(null);
  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const checkAvail = useCallback(async () => {
    const [vi, en] = await Promise.all([
      providerRef.current.checkAvailability('vi'),
      providerRef.current.checkAvailability('en'),
    ]);
    setAvailability({ vi, en });
  }, []);

  useEffect(() => {
    void checkAvail();
    const provider = providerRef.current;
    return () => {
      abortRef.current?.abort();
      provider.destroy();
    };
  }, [checkAvail]);

  const toggleTarget = (lang: TranslationTargetLanguage) => {
    setTargets((prev) => {
      if (prev.includes(lang)) {
        return prev.length === 1 ? prev : prev.filter((l) => l !== lang);
      }
      return [...prev, lang];
    });
  };

  const handleDownload = async (lang: TranslationTargetLanguage) => {
    setErrorMsg(null);
    setNotice(null);
    try {
      await providerRef.current.downloadLanguagePair(lang, (p) => {
        setDownloadPct((prev) => ({ ...prev, [lang]: Math.round(p * 100) }));
      });
      setNotice(`Mô hình ja → ${lang} đã sẵn sàng.`);
      await checkAvail();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTranslateAndLookup = async () => {
    const clean = text.trim();
    if (!clean) return;
    setErrorMsg(null);
    setNotice(null);
    setResult(null);

    // Local dictionary lookup always succeeds even if Chrome Built-in AI is unavailable
    const dictResult = await onLookup(clean.slice(0, 200));
    setLookupRes(dictResult);

    const controller = new AbortController();
    abortRef.current = controller;
    setTranslating(true);
    try {
      const trans = await providerRef.current.translate(
        {
          text: clean,
          sourceLanguage: 'ja',
          targets,
          operation: 'translate',
          userConsentedToExternalTransfer: false,
        },
        { signal: controller.signal },
      );
      setResult(trans);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setTranslating(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setTranslating(false);
  };

  const handleCopy = async () => {
    const lines = [result?.translationVi ?? '', result?.translationEn ?? ''].filter(Boolean);
    if (lines.length === 0) return;
    await navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    setNotice(t.copiedNotice);
  };

  const handleSaveSentence = async () => {
    if (!text.trim()) return;
    const top = lookupRes?.candidates[0];
    await onSave({
      dictionaryId: top?.entry.id,
      headword: top?.entry.headword ?? text.trim().slice(0, 40),
      reading: top?.entry.reading ?? text.trim().slice(0, 60),
      meaningsVi: top?.entry.senses.flatMap((s) => s.meaningsVi).filter(Boolean) ?? [],
      viStatus: top?.entry.senses[0]?.viStatus ?? 'unavailable',
      meaningsEn: top?.entry.senses.flatMap((s) => s.meaningsEn).slice(0, 8) ?? [],
      sinoVi:
        top?.kanjiDetails.flatMap((k) =>
          k.sinoVi.length > 0 ? [`${k.character}:${k.sinoVi[0]}`] : [],
        ) ?? [],
      pos: top?.entry.pos.slice(0, 6) ?? [],
      jlptLevel: top?.entry.jlptLevel,
      sentence: text.trim().slice(0, 1000),
      translationVi: result?.translationVi,
      translationEn: result?.translationEn,
      translationProvider: result?.providerId,
      tags: ['studio-translate'],
    });
    setNotice(`✓ ${t.savedWord}`);
  };

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="studio-translate-workspace">
      <header className="yk-studio-page-header" style={{ marginBottom: 4 }}>
        <h1 className="yk-studio-page-title">{t.navTranslate}</h1>
        <p className="yk-studio-page-sub">
          Sử dụng Chrome Built-in Translator (trên thiết bị) kết hợp từ điển cục bộ Yakou. Phiên bản
          web không nhận khóa Gemini API — vui lòng dùng Yakou Extension cho Gemini BYOK.
        </p>
      </header>

      <div className="yk-entry-card" style={{ gap: 10 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {(['vi', 'en'] as const).map((lang) => {
            const info = availability?.[lang];
            const pct = downloadPct[lang];
            return (
              <div key={lang} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <span className="yk-badge" data-testid={`web-builtin-status-${lang}`}>
                  ja → {lang}: {info?.status ?? '...'}
                </span>
                {info?.status === 'downloadable' || info?.status === 'downloading' ? (
                  <button
                    type="button"
                    className="yk-btn yk-btn-sm"
                    onClick={() => void handleDownload(lang)}
                  >
                    {pct !== undefined ? `${pct}%` : 'Tải mô hình'}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>

        <textarea
          className="yk-textarea yk-jp"
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Dán câu hoặc đoạn tiếng Nhật vào đây (ví dụ: 今日は天気がいいですね。)"
          data-testid="studio-translate-input"
        />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 14, fontSize: 13 }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={targets.includes('vi')}
                onChange={() => toggleTarget('vi')}
              />
              Tiếng Việt
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={targets.includes('en')}
                onChange={() => toggleTarget('en')}
              />
              English
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {translating ? (
              <button type="button" className="yk-btn yk-btn-danger" onClick={handleCancel}>
                {t.cancel}
              </button>
            ) : null}
            <button
              type="button"
              className="yk-btn"
              disabled={!text.trim()}
              onClick={async () => {
                setLookupRes(await onLookup(text.trim().slice(0, 200)));
              }}
              data-testid="studio-translate-lookup-btn"
            >
              Tra từ cục bộ
            </button>
            <button
              type="button"
              className="yk-btn yk-btn-primary"
              disabled={!text.trim() || translating}
              onClick={() => void handleTranslateAndLookup()}
              data-testid="studio-translate-run-btn"
            >
              {translating ? '...' : t.translateAction}
            </button>
          </div>
        </div>
      </div>

      {notice ? <div className="yk-notice">{notice}</div> : null}
      {errorMsg ? (
        <div className="yk-notice yk-notice-error" data-testid="studio-translate-error">
          {errorMsg}
        </div>
      ) : null}

      {result ? (
        <div className="yk-entry-card" style={{ gap: 8 }} data-testid="studio-translate-result">
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
            <span className="yk-badge">{result.providerId}</span>
            <span className="yk-provenance">{result.elapsedMs} ms</span>
          </div>
          {result.translationVi ? (
            <div>
              <div className="yk-meaning-label">{t.translationViLabel}</div>
              <div className="yk-meaning-vi">{result.translationVi}</div>
            </div>
          ) : null}
          {result.translationEn ? (
            <div>
              <div className="yk-meaning-label">{t.translationEnLabel}</div>
              <div className="yk-meaning-en">{result.translationEn}</div>
            </div>
          ) : null}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleCopy()}>
              {t.copyAction}
            </button>
            <button
              type="button"
              className="yk-btn yk-btn-sm yk-btn-primary"
              onClick={() => void handleSaveSentence()}
            >
              {t.saveWithTranslation}
            </button>
          </div>
        </div>
      ) : null}

      {lookupRes ? (
        <DictionaryResultView
          response={lookupRes}
          locale={locale}
          showFurigana={showFurigana}
          showSinoVi={showSinoVi}
          showEnglish={showEnglish}
          savedKeys={savedKeys}
          contextSentence={text.trim()}
          onSaveCandidate={onSave}
          onSelectToken={async (surface) => {
            setLookupRes(await onLookup(surface));
          }}
        />
      ) : null}
    </section>
  );
}
