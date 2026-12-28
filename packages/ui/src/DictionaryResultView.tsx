import { useState } from 'react';
import type {
  CreateVocabularyInput,
  Locale,
  LookupCandidate,
  LookupResponse,
} from '@yakou/shared-types';
import { getMessages } from '@yakou/shared-types';
import { RubyText } from './RubyText.js';

export interface DictionaryResultViewProps {
  response: LookupResponse;
  locale: Locale;
  showFurigana?: boolean;
  showSinoVi?: boolean;
  showEnglish?: boolean;
  compact?: boolean;
  savedKeys?: ReadonlySet<string>;
  contextSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  defaultCaptureSentence?: boolean;
  defaultCaptureSource?: boolean;
  onSaveCandidate?: (input: CreateVocabularyInput) => Promise<void> | void;
  onSelectToken?: (tokenSurface: string) => void;
}

export function makeCandidateKey(headword: string, reading: string): string {
  return `${headword}::${reading}`;
}

export function DictionaryResultView({
  response,
  locale,
  showFurigana = true,
  showSinoVi = true,
  showEnglish = true,
  compact = false,
  savedKeys,
  contextSentence,
  sourceUrl,
  sourceTitle,
  defaultCaptureSentence = false,
  defaultCaptureSource = false,
  onSaveCandidate,
  onSelectToken,
}: DictionaryResultViewProps) {
  const t = getMessages(locale);
  const [captureSentence, setCaptureSentence] = useState(defaultCaptureSentence);
  const [captureSource, setCaptureSource] = useState(defaultCaptureSource);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [localSavedIds, setLocalSavedIds] = useState<Set<string>>(() => new Set());
  const [activeToken, setActiveToken] = useState<string | null>(null);

  if (response.status === 'error') {
    return (
      <div className="yk-notice yk-notice-error" role="alert">
        <strong>{t.dictErrorTitle}</strong>
        {response.errorMessage ? <div>{response.errorMessage}</div> : null}
      </div>
    );
  }

  if (response.status === 'empty' || response.status === 'non_japanese') {
    return <div className="yk-empty-state">{t.nonJapaneseHint}</div>;
  }

  const handleSave = async (candidate: LookupCandidate) => {
    if (!onSaveCandidate) return;
    setSavingId(candidate.entry.id);
    try {
      const meaningsVi = [
        ...new Set(candidate.entry.senses.flatMap((s) => s.meaningsVi).filter(Boolean)),
      ];
      const meaningsEn = [
        ...new Set(candidate.entry.senses.flatMap((s) => s.meaningsEn).filter(Boolean)),
      ];
      const statusSet = new Set(candidate.entry.senses.map((s) => s.viStatus));
      const viStatus = statusSet.has('human-reviewed')
        ? 'human-reviewed'
        : statusSet.has('imported')
          ? 'imported'
          : statusSet.has('ai-reviewed')
            ? 'ai-reviewed'
            : statusSet.has('ai-generated')
              ? 'ai-generated'
              : 'unavailable';

      const sinoVi = candidate.kanjiDetails.flatMap((k) =>
        k.sinoVi.length > 0 ? [`${k.character}:${k.sinoVi[0]}`] : [],
      );

      const input: CreateVocabularyInput = {
        dictionaryId: candidate.entry.id,
        headword: candidate.entry.headword,
        reading: candidate.entry.reading,
        meaningsVi,
        viStatus,
        meaningsEn: meaningsEn.slice(0, 12),
        sinoVi,
        pos: candidate.entry.pos.slice(0, 8),
        ...(candidate.entry.jlptLevel ? { jlptLevel: candidate.entry.jlptLevel } : {}),
        ...(captureSentence && contextSentence ? { sentence: contextSentence.slice(0, 1000) } : {}),
        ...(captureSource && sourceUrl
          ? {
              source: {
                url: sourceUrl,
                ...(sourceTitle ? { title: sourceTitle.slice(0, 300) } : {}),
                capturedAt: new Date().toISOString(),
              },
            }
          : {}),
        tags: candidate.entry.jlptLevel ? [candidate.entry.jlptLevel] : [],
      };

      await onSaveCandidate(input);
      setLocalSavedIds((prev) => new Set(prev).add(candidate.entry.id));
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="yk-result-stack">
      {response.isSentence ? (
        <div className="yk-notice" data-testid="sentence-mode-notice">
          <div>{t.sentenceNotice}</div>
          {response.tokens.length > 0 ? (
            <div style={{ marginTop: 8 }}>
              <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
                {t.sentenceTokensLabel}
              </div>
              <div className="yk-token-bar">
                {response.tokens.map((tok, idx) => (
                  <button
                    key={`${tok.surface}-${idx}`}
                    type="button"
                    className={[
                      'yk-token-chip',
                      tok.found ? 'is-found' : 'is-unknown',
                      activeToken === tok.surface ? 'is-active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={!tok.found}
                    onClick={() => {
                      setActiveToken(tok.surface);
                      onSelectToken?.(tok.surface);
                    }}
                    title={tok.baseForm ? `${tok.baseForm} (${tok.reading ?? ''})` : undefined}
                  >
                    {tok.surface}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {onSaveCandidate && (contextSentence || sourceUrl) ? (
        <div className="yk-save-opts">
          {contextSentence ? (
            <label>
              <input
                type="checkbox"
                checked={captureSentence}
                onChange={(e) => setCaptureSentence(e.target.checked)}
              />
              {t.includeSentence}
            </label>
          ) : null}
          {sourceUrl ? (
            <label>
              <input
                type="checkbox"
                checked={captureSource}
                onChange={(e) => setCaptureSource(e.target.checked)}
              />
              {t.includeSource}
            </label>
          ) : null}
        </div>
      ) : null}

      {response.candidates.length === 0 ? (
        <div className="yk-empty-state" data-testid="dict-not-found">
          <strong>{t.notFoundTitle}</strong>
          <span>{t.notFoundBody}</span>
        </div>
      ) : (
        response.candidates.map((cand) => {
          const isSaved =
            localSavedIds.has(cand.entry.id) ||
            (savedKeys?.has(makeCandidateKey(cand.entry.headword, cand.entry.reading)) ?? false);
          const isSaving = savingId === cand.entry.id;

          return (
            <article className="yk-entry-card" key={cand.entry.id} data-testid="dict-entry-card">
              <div className="yk-entry-header">
                <div>
                  <div
                    className={
                      compact
                        ? 'yk-headword yk-headword-compact yk-jp-serif'
                        : 'yk-headword yk-jp-serif'
                    }
                  >
                    <RubyText segments={cand.ruby} showFurigana={showFurigana} />
                  </div>
                  <div className="yk-reading-line">
                    <span className="yk-jp">{cand.entry.reading}</span>
                    {cand.entry.jlptLevel ? (
                      <span className="yk-badge yk-badge-jlpt">{cand.entry.jlptLevel}</span>
                    ) : null}
                    {cand.entry.pos.slice(0, 3).map((pos) => (
                      <span className="yk-badge yk-badge-pos" key={pos}>
                        {pos}
                      </span>
                    ))}
                  </div>
                </div>

                {onSaveCandidate ? (
                  <button
                    type="button"
                    className={isSaved ? 'yk-btn yk-btn-sm yk-badge-saved' : 'yk-btn yk-btn-sm yk-btn-primary'}
                    disabled={isSaved || isSaving}
                    onClick={() => void handleSave(cand)}
                    data-testid="save-vocab-btn"
                  >
                    {isSaved ? `✓ ${t.savedWord}` : isSaving ? t.savingWord : t.saveWord}
                  </button>
                ) : null}
              </div>

              {cand.deinflection ? (
                <div className="yk-deinflect-line" data-testid="deinflection-trace">
                  {t.deinflectedFrom}:{' '}
                  <span className="yk-jp">{cand.deinflection.surface}</span> →{' '}
                  <strong className="yk-jp">{cand.entry.headword}</strong> (
                  {cand.deinflection.reasons.join(' ← ')})
                </div>
              ) : null}

              {cand.entry.senses.slice(0, compact ? 2 : 5).map((sense) => (
                <div className="yk-sense-block" key={sense.senseNumber}>
                  <div className="yk-meaning-label">
                    {t.viMeaningLabel}
                    {cand.entry.senses.length > 1 ? ` · #${sense.senseNumber}` : ''}
                  </div>
                  {sense.meaningsVi.length > 0 ? (
                    <>
                      <div className="yk-meaning-vi">{sense.meaningsVi.join(', ')}</div>
                      <div className="yk-provenance" data-testid="vi-status-note">
                        {sense.viStatus === 'human-reviewed'
                          ? t.viHumanReviewedNote
                          : sense.viStatus === 'imported'
                            ? t.viImportedNote
                            : sense.viStatus === 'ai-reviewed'
                              ? t.viAiReviewedNote
                              : t.viAiGeneratedNote}
                        {sense.viLicense ? ` · ${sense.viLicense}` : ''}
                      </div>
                    </>
                  ) : (
                    <div className="yk-meaning-missing">{t.viUnavailable}</div>
                  )}

                  {showEnglish && sense.meaningsEn.length > 0 ? (
                    <>
                      <div className="yk-meaning-label" style={{ marginTop: 3 }}>
                        {t.enMeaningLabel}
                      </div>
                      <div className="yk-meaning-en">{sense.meaningsEn.join('; ')}</div>
                    </>
                  ) : null}

                  {sense.usageNote ? (
                    <div className="yk-provenance">{sense.usageNote}</div>
                  ) : null}

                  {!compact && sense.example ? (
                    <div className="yk-example-box">
                      <div className="yk-jp">{sense.example.ja}</div>
                      {sense.example.vi ? <div>{sense.example.vi}</div> : null}
                      {showEnglish && sense.example.en ? (
                        <div className="yk-provenance">{sense.example.en}</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ))}

              {showSinoVi && cand.kanjiDetails.length > 0 ? (
                <div>
                  <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
                    {t.kanjiBreakdown}
                  </div>
                  <div className="yk-kanji-grid">
                    {cand.kanjiDetails.map((kanji) => (
                      <div className="yk-kanji-tile" key={kanji.character}>
                        <div className="yk-kanji-char yk-jp-serif">{kanji.character}</div>
                        <div className="yk-kanji-hanviet" data-testid="kanji-sinovi">
                          {kanji.sinoVi.length > 0 ? kanji.sinoVi.join(' · ') : '—'}
                        </div>
                        {kanji.variants && kanji.variants.length > 0 ? (
                          <div className="yk-kanji-meta yk-jp">
                            {t.kanjiVariantLabel}: {kanji.variants.slice(0, 3).join(', ')}
                          </div>
                        ) : null}
                        {kanji.onReadings.length > 0 ? (
                          <div className="yk-kanji-meta yk-jp">
                            ON: {kanji.onReadings.slice(0, 2).join(', ')}
                          </div>
                        ) : null}
                        {kanji.kunReadings.length > 0 ? (
                          <div className="yk-kanji-meta yk-jp">
                            KUN: {kanji.kunReadings.slice(0, 2).join(', ')}
                          </div>
                        ) : null}
                        {kanji.meaningsEn.length > 0 ? (
                          <div className="yk-kanji-meta">
                            {kanji.meaningsEn.slice(0, 2).join(', ')}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </article>
          );
        })
      )}
    </div>
  );
}
