import { useMemo, useState } from 'react';
import type {
  JlptLevel,
  Locale,
  UpdateVocabularyInput,
  VocabularyItem,
} from '@yakou/shared-types';
import { getMessages, isSafeHttpUrl } from '@yakou/shared-types';

export interface VocabularyManagerViewProps {
  items: VocabularyItem[];
  locale: Locale;
  onUpdate: (id: string, patch: UpdateVocabularyInput) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onAddToDeck?: (item: VocabularyItem) => Promise<void> | void;
}

const JLPT_LEVELS: JlptLevel[] = ['N5', 'N4', 'N3', 'N2', 'N1'];

export function VocabularyManagerView({
  items,
  locale,
  onUpdate,
  onDelete,
  onAddToDeck,
}: VocabularyManagerViewProps) {
  const t = getMessages(locale);
  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState<'ALL' | JlptLevel>('ALL');
  const [tagFilter, setTagFilter] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Edit form draft state
  const [draftVi, setDraftVi] = useState('');
  const [draftEn, setDraftEn] = useState('');
  const [draftSentence, setDraftSentence] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftTags, setDraftTags] = useState('');

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      for (const tag of item.tags) set.add(tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (levelFilter !== 'ALL' && item.jlptLevel !== levelFilter) return false;
      if (tagFilter && !item.tags.includes(tagFilter)) return false;
      if (!q) return true;
      const fields = [
        item.headword,
        item.reading,
        ...item.meaningsVi,
        ...item.meaningsEn,
        ...item.sinoVi,
        item.sentence ?? '',
        item.translationVi ?? '',
        item.translationEn ?? '',
        item.grammarNotes ?? '',
        item.notes ?? '',
        ...item.tags,
      ];
      return fields.some((f) => f.toLowerCase().includes(q));
    });
  }, [items, search, levelFilter, tagFilter]);

  const startEdit = (item: VocabularyItem) => {
    setEditingId(item.id);
    setConfirmDeleteId(null);
    setDraftVi(item.meaningsVi.join(', '));
    setDraftEn(item.meaningsEn.join('; '));
    setDraftSentence(item.sentence ?? '');
    setDraftNotes(item.notes ?? '');
    setDraftTags(item.tags.join(', '));
  };

  const commitEdit = async (item: VocabularyItem) => {
    const meaningsVi = draftVi
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const meaningsEn = draftEn
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const tags = draftTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    await onUpdate(item.id, {
      meaningsVi,
      viStatus: meaningsVi.length > 0 ? 'human-reviewed' : 'unavailable',
      meaningsEn,
      sentence: draftSentence.trim(),
      notes: draftNotes.trim(),
      tags,
    });
    setEditingId(null);
  };

  return (
    <div>
      <div className="yk-vocab-controls">
        <input
          type="search"
          className="yk-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchPlaceholder}
          data-testid="vocab-search-input"
        />
        <select
          className="yk-select"
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value as 'ALL' | JlptLevel)}
          aria-label={t.filterAllLevels}
        >
          <option value="ALL">{t.filterAllLevels}</option>
          {JLPT_LEVELS.map((lvl) => (
            <option key={lvl} value={lvl}>
              {lvl}
            </option>
          ))}
        </select>
        <select
          className="yk-select"
          value={tagFilter}
          onChange={(e) => setTagFilter(e.target.value)}
          aria-label={t.filterAllTags}
        >
          <option value="">{t.filterAllTags}</option>
          {allTags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="yk-empty-state" data-testid="vocab-empty-state">
          {t.noSavedWords}
        </div>
      ) : (
        <div className="yk-vocab-list">
          {filtered.map((item) => {
            const isEditing = editingId === item.id;
            const isConfirmingDelete = confirmDeleteId === item.id;
            const safeUrl =
              item.source?.url && isSafeHttpUrl(item.source.url) ? item.source.url : undefined;

            return (
              <article className="yk-vocab-card" key={item.id} data-testid="vocab-card">
                <div className="yk-entry-header">
                  <div>
                    <div className="yk-headword yk-headword-compact yk-jp-serif">
                      {item.headword}
                    </div>
                    <div className="yk-vocab-meta-row">
                      <span className="yk-jp" style={{ color: 'var(--yk-text-muted)' }}>
                        {item.reading}
                      </span>
                      {item.jlptLevel ? (
                        <span className="yk-badge yk-badge-jlpt">{item.jlptLevel}</span>
                      ) : null}
                      {item.sinoVi.length > 0 ? (
                        <span className="yk-badge">{item.sinoVi.join(' · ')}</span>
                      ) : null}
                      {item.tags.map((tag) => (
                        <span className="yk-badge" key={tag}>
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {!isEditing && onAddToDeck ? (
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm"
                        onClick={() => void onAddToDeck(item)}
                        data-testid="vocab-add-to-deck-btn"
                      >
                        {t.addToDeck}
                      </button>
                    ) : null}
                    {!isEditing ? (
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm"
                        onClick={() => startEdit(item)}
                      >
                        {t.edit}
                      </button>
                    ) : null}
                    {isConfirmingDelete ? (
                      <>
                        <button
                          type="button"
                          className="yk-btn yk-btn-sm yk-btn-danger"
                          onClick={async () => {
                            await onDelete(item.id);
                            setConfirmDeleteId(null);
                          }}
                          data-testid="confirm-delete-btn"
                        >
                          {t.confirmDelete}
                        </button>
                        <button
                          type="button"
                          className="yk-btn yk-btn-sm"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {t.cancel}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm yk-btn-danger"
                        onClick={() => setConfirmDeleteId(item.id)}
                      >
                        {t.delete}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label>
                      <div className="yk-meaning-label">{t.viMeaningLabel}</div>
                      <input
                        className="yk-input"
                        value={draftVi}
                        onChange={(e) => setDraftVi(e.target.value)}
                      />
                    </label>
                    <label>
                      <div className="yk-meaning-label">{t.enMeaningLabel}</div>
                      <input
                        className="yk-input"
                        value={draftEn}
                        onChange={(e) => setDraftEn(e.target.value)}
                      />
                    </label>
                    <label>
                      <div className="yk-meaning-label">{t.sentenceLabel}</div>
                      <textarea
                        className="yk-textarea yk-jp"
                        rows={2}
                        value={draftSentence}
                        onChange={(e) => setDraftSentence(e.target.value)}
                      />
                    </label>
                    <label>
                      <div className="yk-meaning-label">{t.notesLabel}</div>
                      <textarea
                        className="yk-textarea"
                        rows={2}
                        value={draftNotes}
                        onChange={(e) => setDraftNotes(e.target.value)}
                      />
                    </label>
                    <label>
                      <div className="yk-meaning-label">{t.tagsLabel}</div>
                      <input
                        className="yk-input"
                        value={draftTags}
                        onChange={(e) => setDraftTags(e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="yk-btn yk-btn-primary yk-btn-sm"
                        onClick={() => void commitEdit(item)}
                      >
                        {t.saveChanges}
                      </button>
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm"
                        onClick={() => setEditingId(null)}
                      >
                        {t.cancel}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      {item.meaningsVi.length > 0 ? (
                        <div className="yk-meaning-vi">{item.meaningsVi.join(', ')}</div>
                      ) : (
                        <div className="yk-meaning-missing">{t.viUnavailable}</div>
                      )}
                      {item.meaningsEn.length > 0 ? (
                        <div className="yk-meaning-en">{item.meaningsEn.join('; ')}</div>
                      ) : null}
                    </div>
                    {item.sentence ? (
                      <div className="yk-example-box">
                        <span className="yk-jp">{item.sentence}</span>
                      </div>
                    ) : null}
                    {item.translationVi || item.translationEn ? (
                      <div
                        className="yk-example-box"
                        style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
                        data-testid="vocab-saved-translation"
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                          <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
                          {item.translationProvider ? (
                            <span className="yk-badge">{item.translationProvider}</span>
                          ) : null}
                        </div>
                        {item.translationVi ? (
                          <div>
                            <div className="yk-meaning-label">{t.translationViLabel}</div>
                            <div className="yk-meaning-vi">{item.translationVi}</div>
                          </div>
                        ) : null}
                        {item.translationEn ? (
                          <div>
                            <div className="yk-meaning-label">{t.translationEnLabel}</div>
                            <div className="yk-meaning-en">{item.translationEn}</div>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    {item.grammarNotes ? (
                      <div className="yk-example-box" data-testid="vocab-grammar-notes">
                        <div className="yk-meaning-label">{t.grammarExplanationTitle}</div>
                        <div style={{ whiteSpace: 'pre-wrap', fontSize: 12.5 }}>
                          {item.grammarNotes}
                        </div>
                      </div>
                    ) : null}
                    {item.notes ? (
                      <div className="yk-provenance">
                        <strong>{t.notesLabel}:</strong> {item.notes}
                      </div>
                    ) : null}
                    {safeUrl ? (
                      <div className="yk-provenance">
                        <strong>{t.sourceLabel}:</strong>{' '}
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="yk-link"
                        >
                          {item.source?.title || safeUrl}
                        </a>
                      </div>
                    ) : item.source?.title ? (
                      <div className="yk-provenance">
                        <strong>{t.sourceLabel}:</strong> {item.source.title}
                      </div>
                    ) : null}
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
