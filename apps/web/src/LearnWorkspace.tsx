import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ALL_SRS_CARD_TYPES,
  DEFAULT_SRS_CARD_TEMPLATE,
  getMessages,
  isSafeHttpUrl,
  type Locale,
  type SrsCard,
  type SrsCardTemplateConfig,
  type SrsCardType,
  type SrsDeck,
  type SrsNote,
  type SrsRating,
  type SrsReviewLog,
} from '@yakou/shared-types';
import {
  buildClozeSentence,
  buildStudyQueue,
  checkTypedAnswer,
  computeDailyActivity,
  computeDeckStats,
  getDeckDisplayPath,
  previewRatings,
} from '@yakou/srs-engine';
import {
  createDeck,
  DEFAULT_DECK_ID,
  deleteDeck,
  deleteSrsCard,
  deleteSrsNote,
  moveNotesToDeck,
  submitCardReview,
  undoLastReview,
  updateDeck,
  type YakouDatabase,
} from '@yakou/storage';

const CARD_TYPE_LABELS: Record<Locale, Record<SrsCardType, string>> = {
  vi: {
    'kanji-to-meaning': 'Kanji → Nghĩa',
    'kana-to-meaning': 'Kana → Nghĩa',
    'vi-to-ja': 'Việt → Nhật',
    'en-to-ja': 'Anh → Nhật',
    'ja-to-kana': 'Nhật → Cách đọc Kana',
    'sentence-cloze': 'Điền từ trong câu (Cloze)',
    'listening-recognition': 'Nghe nhận diện (TTS)',
  },
  en: {
    'kanji-to-meaning': 'Kanji → Meaning',
    'kana-to-meaning': 'Kana → Meaning',
    'vi-to-ja': 'Vietnamese → Japanese',
    'en-to-ja': 'English → Japanese',
    'ja-to-kana': 'Japanese → Kana reading',
    'sentence-cloze': 'Sentence Cloze',
    'listening-recognition': 'Listening (TTS)',
  },
  ja: {
    'kanji-to-meaning': '漢字 → 意味',
    'kana-to-meaning': '仮名 → 意味',
    'vi-to-ja': 'ベトナム語 → 日本語',
    'en-to-ja': '英語 → 日本語',
    'ja-to-kana': '日本語 → 読み方',
    'sentence-cloze': '例文穴埋め',
    'listening-recognition': 'リスニング (TTS)',
  },
};

function makeEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `evt_${crypto.randomUUID()}`;
  }
  return `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function speakJapanese(text: string): { ok: boolean; reason?: string } {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { ok: false, reason: 'Trình duyệt không hỗ trợ Speech Synthesis cục bộ.' };
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'ja-JP';
    const voices = window.speechSynthesis.getVoices?.() ?? [];
    const jaVoice = voices.find((v) => v.lang.toLowerCase().startsWith('ja'));
    if (jaVoice) utter.voice = jaVoice;
    window.speechSynthesis.speak(utter);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'TTS failed.' };
  }
}

export interface LearnWorkspaceProps {
  db: YakouDatabase;
  locale: Locale;
  decks: SrsDeck[];
  notes: SrsNote[];
  cards: SrsCard[];
  reviewLogs: SrsReviewLog[];
  focusMode: boolean;
  onToggleFocusMode: (next: boolean) => void;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

type LearnView = 'decks' | 'study' | 'history' | 'manage';

export function LearnWorkspace(props: LearnWorkspaceProps) {
  const { db, locale, decks, notes, cards, reviewLogs, focusMode, onToggleFocusMode, onRefresh, onNotice, onError } = props;
  const t = getMessages(locale);
  const typeLabels = CARD_TYPE_LABELS[locale];

  const [view, setView] = useState<LearnView>('decks');
  const [activeDeckId, setActiveDeckId] = useState<string>(DEFAULT_DECK_ID);
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Create deck draft
  const [newDeckName, setNewDeckName] = useState('');
  const [newDeckParent, setNewDeckParent] = useState('');
  const [newDeckDailyNew, setNewDeckDailyNew] = useState(20);
  const [newDeckDailyReview, setNewDeckDailyReview] = useState(200);
  const [newDeckGoal, setNewDeckGoal] = useState(20);
  const [newDeckTypes, setNewDeckTypes] = useState<SrsCardType[]>([
    'kanji-to-meaning',
    'kana-to-meaning',
    'ja-to-kana',
    'sentence-cloze',
  ]);

  // Edit deck draft (in manage view)
  const [editDeckName, setEditDeckName] = useState('');
  const [editDeckDailyNew, setEditDeckDailyNew] = useState(20);
  const [editDeckDailyReview, setEditDeckDailyReview] = useState(200);
  const [editDeckGoal, setEditDeckGoal] = useState(20);
  const [editDeckRetention, setEditDeckRetention] = useState(0.9);
  const [editDeckTypes, setEditDeckTypes] = useState<SrsCardType[]>([]);
  const [editTemplate, setEditTemplate] = useState<SrsCardTemplateConfig>(DEFAULT_SRS_CARD_TEMPLATE);
  const [moveTargetDeckId, setMoveTargetDeckId] = useState<string>(DEFAULT_DECK_ID);

  // Study session state
  const [studyQueue, setStudyQueue] = useState<SrsCard[]>([]);
  const [waitingCards, setWaitingCards] = useState<SrsCard[]>([]);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionRatings, setSessionRatings] = useState<Record<SrsRating, number>>({ 1: 0, 2: 0, 3: 0, 4: 0 });
  const [revealed, setRevealed] = useState(false);
  const [typedInput, setTypedInput] = useState('');
  const [typedFeedback, setTypedFeedback] = useState<{ correct: boolean; expected: string } | null>(null);
  const [audioMsg, setAudioMsg] = useState<string | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const cardStartedAtRef = useRef<number>(Date.now());
  const busyReviewRef = useRef(false);

  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const decksById = useMemo(() => new Map(decks.map((d) => [d.id, d])), [decks]);
  const activeDeck = decksById.get(activeDeckId) ?? decks[0];
  const currentCard = studyQueue[0];
  const currentNote = currentCard ? notesById.get(currentCard.noteId) : undefined;
  const currentDeck = currentCard ? (decksById.get(currentCard.deckId) ?? activeDeck) : activeDeck;

  const currentPreviews = useMemo(() => {
    if (!currentCard) return null;
    return previewRatings(currentCard, new Date(), {
      desiredRetention: currentDeck?.desiredRetention ?? 0.9,
      enableFuzz: currentDeck?.enableFuzz ?? true,
      locale,
    });
  }, [currentCard, currentDeck, locale]);

  const dailyActivity = useMemo(
    () => computeDailyActivity(reviewLogs, 14, new Date()),
    [reviewLogs],
  );
  const maxDailyReviews = useMemo(
    () => Math.max(1, ...dailyActivity.map((d) => d.reviews)),
    [dailyActivity],
  );

  const toggleTypeInList = (list: SrsCardType[], ct: SrsCardType): SrsCardType[] => {
    if (list.includes(ct)) {
      if (list.length === 1) return list; // keep at least 1 enabled
      return list.filter((x) => x !== ct);
    }
    return [...list, ct];
  };

  const handleStartStudy = useCallback(
    (deckId: string) => {
      const deck = decksById.get(deckId);
      if (!deck) return;
      const snap = buildStudyQueue({
        cards,
        deck,
        allDecks: decks,
        reviewLogsToday: reviewLogs,
        now: new Date(),
      });
      setActiveDeckId(deckId);
      setStudyQueue(snap.queue);
      setWaitingCards([]);
      setSessionReviewed(0);
      setSessionRatings({ 1: 0, 2: 0, 3: 0, 4: 0 });
      setRevealed(false);
      setTypedInput('');
      setTypedFeedback(null);
      setAudioMsg(null);
      cardStartedAtRef.current = Date.now();
      setView('study');
    },
    [cards, decks, decksById, reviewLogs],
  );

  const handleOpenManage = (deck: SrsDeck) => {
    setActiveDeckId(deck.id);
    setEditDeckName(deck.name);
    setEditDeckDailyNew(deck.dailyNewLimit);
    setEditDeckDailyReview(deck.dailyReviewLimit);
    setEditDeckGoal(deck.dailyGoalCards);
    setEditDeckRetention(deck.desiredRetention);
    setEditDeckTypes(deck.enabledCardTypes);
    setEditTemplate(deck.template);
    setMoveTargetDeckId(decks.find((d) => d.id !== deck.id)?.id ?? DEFAULT_DECK_ID);
    setView('manage');
  };

  const handleCreateDeckSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!newDeckName.trim()) {
      onError('Vui lòng nhập tên bộ thẻ.');
      return;
    }
    try {
      const created = await createDeck(db, {
        name: newDeckName.trim(),
        ...(newDeckParent ? { parentId: newDeckParent } : {}),
        enabledCardTypes: newDeckTypes,
        dailyNewLimit: newDeckDailyNew,
        dailyReviewLimit: newDeckDailyReview,
        dailyGoalCards: newDeckGoal,
      });
      setNewDeckName('');
      setNewDeckParent('');
      setShowCreateForm(false);
      await onRefresh();
      onNotice(`Đã tạo bộ thẻ "${created.name}".`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveDeckSettings = async () => {
    if (!activeDeck) return;
    await updateDeck(db, activeDeck.id, {
      name: editDeckName.trim() || activeDeck.name,
      dailyNewLimit: Math.max(0, Math.min(500, Number(editDeckDailyNew) || 0)),
      dailyReviewLimit: Math.max(0, Math.min(2000, Number(editDeckDailyReview) || 0)),
      dailyGoalCards: Math.max(1, Math.min(500, Number(editDeckGoal) || 20)),
      desiredRetention: Math.max(0.7, Math.min(0.99, Number(editDeckRetention) || 0.9)),
      enabledCardTypes: editDeckTypes,
      template: editTemplate,
    });
    await onRefresh();
    onNotice(`Đã lưu cấu hình bộ thẻ "${editDeckName.trim() || activeDeck.name}".`);
  };

  const handleDeleteDeck = async (deckId: string, mode: 'move-to-default' | 'delete-all') => {
    try {
      const res = await deleteDeck(db, deckId, mode);
      await onRefresh();
      setActiveDeckId(DEFAULT_DECK_ID);
      setView('decks');
      onNotice(
        mode === 'move-to-default'
          ? `Đã xóa bộ thẻ và chuyển ${res.movedNotes} ghi chú về bộ mặc định.`
          : `Đã xóa bộ thẻ và ${res.deletedCards} thẻ.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckTyped = (e?: FormEvent) => {
    e?.preventDefault();
    if (!currentCard || !currentNote) return;
    const res = checkTypedAnswer(typedInput, currentNote, currentCard.cardType);
    setTypedFeedback({
      correct: res.correct,
      expected: res.acceptedAnswers.slice(0, 3).join(' / '),
    });
    setRevealed(true);
  };

  const handleRate = useCallback(
    async (rating: SrsRating) => {
      if (!currentCard || busyReviewRef.current) return;
      busyReviewRef.current = true;
      try {
        const durationMs = Math.max(0, Date.now() - cardStartedAtRef.current);
        const res = await submitCardReview(db, {
          cardId: currentCard.id,
          rating,
          durationMs,
          reviewEventId: makeEventId(),
          now: new Date(),
        });

        setSessionReviewed((n) => n + 1);
        setSessionRatings((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
        setUndoCount((n) => n + 1);

        // Never allow reviewing an Again/learning card BEFORE its scheduled due time!
        const dueMs = Date.parse(res.card.scheduling.due);
        const nowMs = Date.now();
        const isShortIntraDay = rating === 1 && dueMs - nowMs <= 20 * 60 * 1000;
        if (isShortIntraDay) {
          if (dueMs <= nowMs) {
            setStudyQueue((prev) => {
              const rest = prev.slice(1);
              return [...rest.slice(0, 2), res.card, ...rest.slice(2)];
            });
          } else {
            setStudyQueue((prev) => prev.slice(1));
            setWaitingCards((prev) => [...prev.filter((c) => c.id !== res.card.id), res.card]);
          }
        } else {
          setStudyQueue((prev) => prev.slice(1));
        }

        setRevealed(false);
        setTypedInput('');
        setTypedFeedback(null);
        setAudioMsg(null);
        cardStartedAtRef.current = Date.now();
        await onRefresh();
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      } finally {
        busyReviewRef.current = false;
      }
    },
    [currentCard, db, onError, onRefresh],
  );

  const handleUndo = useCallback(async () => {
    const res = await undoLastReview(db, activeDeckId);
    if (!res.undone || !res.restoredCard) {
      onNotice('Không còn lượt ôn nào để hoàn tác.');
      return;
    }
    const restored = res.restoredCard;
    setWaitingCards((prev) => prev.filter((c) => c.id !== restored.id));
    setStudyQueue((prev) => [restored, ...prev.filter((c) => c.id !== restored.id)]);
    setSessionReviewed((n) => Math.max(0, n - 1));
    if (res.undoneLog) {
      const r = res.undoneLog.rating;
      setSessionRatings((prev) => ({ ...prev, [r]: Math.max(0, prev[r] - 1) }));
    }
    setUndoCount((n) => Math.max(0, n - 1));
    setRevealed(false);
    setTypedInput('');
    setTypedFeedback(null);
    cardStartedAtRef.current = Date.now();
    await onRefresh();
    onNotice('Đã hoàn tác lượt đánh giá gần nhất.');
  }, [activeDeckId, db, onNotice, onRefresh]);

  // Auto-play audio for listening-recognition cards when enabled
  useEffect(() => {
    if (
      view === 'study' &&
      !revealed &&
      currentCard?.cardType === 'listening-recognition' &&
      currentNote &&
      currentDeck?.template.autoPlayAudioOnListening
    ) {
      const res = speakJapanese(currentNote.reading || currentNote.headword);
      if (!res.ok) setAudioMsg(res.reason ?? 'TTS không khả dụng.');
    }
  }, [view, revealed, currentCard?.id, currentCard?.cardType, currentNote, currentDeck?.template.autoPlayAudioOnListening]);

  // Promote waiting intra-day Again cards back to the queue ONLY once their scheduled due time has elapsed.
  useEffect(() => {
    if (view !== 'study' || waitingCards.length === 0) return;
    const timer = setInterval(() => {
      const nowMs = Date.now();
      const ready = waitingCards.filter((c) => Date.parse(c.scheduling.due) <= nowMs);
      if (ready.length > 0) {
        const readyIds = new Set(ready.map((c) => c.id));
        setWaitingCards((prev) => prev.filter((c) => !readyIds.has(c.id)));
        setStudyQueue((prev) => [...prev, ...ready]);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [view, waitingCards]);

  // Keyboard shortcuts during study session
  useEffect(() => {
    if (view !== 'study') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select';

      if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey || !isTyping)) {
        e.preventDefault();
        void handleUndo();
        return;
      }

      if (isTyping) return;

      if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        if (tag === 'button') {
          (e.target as HTMLElement).blur();
        }
        setRevealed(true);
        return;
      }

      if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        void handleRate(Number(e.key) as SrsRating);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, revealed, handleRate, handleUndo]);

  const renderCardFront = (card: SrsCard, note: SrsNote, template: SrsCardTemplateConfig) => {
    switch (card.cardType) {
      case 'kanji-to-meaning':
        return (
          <div style={{ textAlign: 'center' }}>
            {template.showFuriganaOnFront ? (
              <div className="yk-jp" style={{ fontSize: 15, color: 'var(--yk-accent)', marginBottom: 4 }}>
                {note.reading}
              </div>
            ) : null}
            <div className="yk-learn-prompt yk-jp-serif">{note.headword}</div>
          </div>
        );

      case 'kana-to-meaning':
        return <div className="yk-learn-prompt yk-jp">{note.reading}</div>;

      case 'vi-to-ja':
        return (
          <div style={{ textAlign: 'center' }}>
            <div className="yk-meaning-label" style={{ marginBottom: 6 }}>
              {t.viMeaningLabel}
            </div>
            <div className="yk-learn-prompt-text">{note.meaningsVi.join('; ')}</div>
          </div>
        );

      case 'en-to-ja':
        return (
          <div style={{ textAlign: 'center' }}>
            <div className="yk-meaning-label" style={{ marginBottom: 6 }}>
              {t.enMeaningLabel}
            </div>
            <div className="yk-learn-prompt-text">{note.meaningsEn.join('; ')}</div>
          </div>
        );

      case 'ja-to-kana':
        return (
          <div style={{ textAlign: 'center' }}>
            <div className="yk-meaning-label" style={{ marginBottom: 6 }}>
              Nhập hoặc nhớ cách đọc Kana
            </div>
            <div className="yk-learn-prompt yk-jp-serif">{note.headword}</div>
          </div>
        );

      case 'sentence-cloze': {
        const cloze = note.sentence ? buildClozeSentence(note.sentence, note.headword, note.reading) : null;
        return (
          <div style={{ textAlign: 'center' }}>
            <div className="yk-meaning-label" style={{ marginBottom: 8 }}>
              Điền từ còn thiếu vào câu
            </div>
            <div className="yk-learn-prompt-text yk-jp">
              {cloze ? cloze.masked : note.sentence || note.headword}
            </div>
            {note.translationVi ? (
              <div className="yk-provenance" style={{ marginTop: 10 }}>
                {note.translationVi}
              </div>
            ) : null}
          </div>
        );
      }

      case 'listening-recognition':
        return (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <div className="yk-meaning-label">Nghe và nhận diện nghĩa</div>
            <button
              type="button"
              className="yk-btn yk-btn-primary"
              onClick={() => {
                const res = speakJapanese(note.reading || note.headword);
                setAudioMsg(res.ok ? 'Đang phát giọng đọc ja-JP cục bộ...' : (res.reason ?? 'TTS không khả dụng.'));
              }}
              data-testid="study-play-audio-btn"
            >
              Phát âm thanh (ja-JP)
            </button>
            {audioMsg ? <div className="yk-provenance">{audioMsg}</div> : null}
          </div>
        );
    }
  };

  return (
    <section data-testid="learn-workspace" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!focusMode ? (
        <header className="yk-studio-page-header" style={{ marginBottom: 0 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <div>
              <h1 className="yk-studio-page-title">{t.navLearn}</h1>
              <p className="yk-studio-page-sub">
                Ôn tập lặp lại ngắt quãng với thuật toán FSRS (`ts-fsrs`) — 100% cục bộ và ngoại tuyến.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={view === 'decks' ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
                onClick={() => setView('decks')}
                data-testid="learn-tab-decks"
              >
                Bộ thẻ ({decks.length})
              </button>
              <button
                type="button"
                className={view === 'history' ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
                onClick={() => setView('history')}
                data-testid="learn-tab-history"
              >
                Tiến độ &amp; Lịch sử ({reviewLogs.length})
              </button>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                onClick={() => setShowCreateForm((v) => !v)}
                data-testid="create-deck-btn"
              >
                + {t.createDeck}
              </button>
            </div>
          </div>
        </header>
      ) : null}

      {showCreateForm && !focusMode ? (
        <form onSubmit={(e) => void handleCreateDeckSubmit(e)} className="yk-entry-card" style={{ gap: 10 }} data-testid="create-deck-form">
          <h2 style={{ margin: 0, fontSize: 16 }}>{t.createDeck}</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
            <label>
              <div className="yk-meaning-label">Tên bộ thẻ</div>
              <input
                className="yk-input"
                value={newDeckName}
                onChange={(e) => setNewDeckName(e.target.value)}
                placeholder="Ví dụ: JLPT N3 — Đọc hiểu"
                data-testid="new-deck-name-input"
              />
            </label>
            <label>
              <div className="yk-meaning-label">Bộ thẻ cha (tùy chọn)</div>
              <select
                className="yk-select"
                value={newDeckParent}
                onChange={(e) => setNewDeckParent(e.target.value)}
              >
                <option value="">(Cấp cao nhất)</option>
                {decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {getDeckDisplayPath(d, decks)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <div className="yk-meaning-label">Thẻ mới / ngày</div>
              <input
                type="number"
                min={0}
                max={500}
                className="yk-input"
                value={newDeckDailyNew}
                onChange={(e) => setNewDeckDailyNew(Number(e.target.value))}
              />
            </label>
            <label>
              <div className="yk-meaning-label">Ôn tập / ngày</div>
              <input
                type="number"
                min={0}
                max={2000}
                className="yk-input"
                value={newDeckDailyReview}
                onChange={(e) => setNewDeckDailyReview(Number(e.target.value))}
              />
            </label>
            <label>
              <div className="yk-meaning-label">Mục tiêu / ngày</div>
              <input
                type="number"
                min={1}
                max={500}
                className="yk-input"
                value={newDeckGoal}
                onChange={(e) => setNewDeckGoal(Number(e.target.value))}
              />
            </label>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12.5 }}>
            {ALL_SRS_CARD_TYPES.map((ct) => (
              <label key={ct} style={{ display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={newDeckTypes.includes(ct)}
                  onChange={() => setNewDeckTypes((prev) => toggleTypeInList(prev, ct))}
                />
                {typeLabels[ct]}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="yk-btn yk-btn-primary yk-btn-sm" data-testid="submit-create-deck-btn">
              {t.createDeck}
            </button>
            <button type="button" className="yk-btn yk-btn-sm" onClick={() => setShowCreateForm(false)}>
              {t.cancel}
            </button>
          </div>
        </form>
      ) : null}

      {view === 'decks' ? (
        <div className="yk-learn-deck-grid" data-testid="learn-deck-list">
          {decks.map((deck) => {
            const stats = computeDeckStats(deck, decks, cards, reviewLogs, new Date());
            const displayPath = getDeckDisplayPath(deck, decks);
            return (
              <article key={deck.id} className="yk-entry-card" style={{ gap: 10 }} data-testid="learn-deck-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 16 }}>{displayPath}</div>
                    {deck.description ? <div className="yk-provenance">{deck.description}</div> : null}
                  </div>
                  <span className="yk-badge">R {Math.round(stats.avgRetrievability * 100)}%</span>
                </div>

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12.5 }}>
                  <span>
                    {t.dueLabel}: <strong>{stats.dueReview + stats.dueLearning}</strong>
                  </span>
                  <span>
                    {t.newLabel}: <strong>{stats.dueNew}</strong>
                  </span>
                  <span>
                    Tổng thẻ: <strong>{stats.totalCards}</strong>
                  </span>
                  {stats.overdueCount > 0 ? (
                    <span style={{ color: 'var(--yk-danger)' }}>Quá hạn: {stats.overdueCount}</span>
                  ) : null}
                </div>

                <div className="yk-learn-progress-track" aria-label="Daily goal progress">
                  <div
                    className="yk-learn-progress-fill"
                    style={{ width: `${stats.goalProgressPct}%` }}
                  />
                </div>
                <div className="yk-provenance">
                  Hôm nay: {stats.reviewedToday + stats.newToday}/{stats.goalTarget} thẻ ({stats.goalProgressPct}%)
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="yk-btn yk-btn-primary yk-btn-sm"
                    onClick={() => handleStartStudy(deck.id)}
                    data-testid="study-deck-btn"
                  >
                    {t.studyNow} ({stats.dueNow})
                  </button>
                  <button
                    type="button"
                    className="yk-btn yk-btn-sm"
                    onClick={() => handleOpenManage(deck)}
                    data-testid="manage-deck-btn"
                  >
                    Cấu hình &amp; thẻ
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}

      {view === 'study' ? (
        <div data-testid="learn-study-session" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                onClick={() => {
                  onToggleFocusMode(false);
                  setView('decks');
                }}
              >
                ← Bộ thẻ
              </button>
              <strong>{activeDeck ? getDeckDisplayPath(activeDeck, decks) : ''}</strong>
              <span className="yk-badge">Còn {studyQueue.length}</span>
              {waitingCards.length > 0 ? (
                <span className="yk-badge" data-testid="study-waiting-badge">
                  Chờ đến giờ: {waitingCards.length}
                </span>
              ) : null}
              <span className="yk-badge">Đã ôn {sessionReviewed}</span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                disabled={undoCount === 0 && reviewLogs.length === 0}
                onClick={() => void handleUndo()}
                data-testid="study-undo-btn"
              >
                {t.undoReview} (Z)
              </button>
              <button
                type="button"
                className={focusMode ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
                onClick={() => onToggleFocusMode(!focusMode)}
                data-testid="study-focus-toggle"
              >
                {t.focusModeLabel}
              </button>
            </div>
          </div>

          {!currentCard || !currentNote || !currentDeck ? (
            <div className="yk-entry-card" style={{ textAlign: 'center', gap: 12, padding: 28 }} data-testid="study-session-summary">
              <h2 style={{ margin: 0 }}>Hoàn thành phiên ôn tập</h2>
              <div style={{ fontSize: 14, color: 'var(--yk-text-muted)' }}>
                Đã đánh giá <strong>{sessionReviewed}</strong> thẻ trong phiên này.
              </div>
              {waitingCards.length > 0 ? (
                <div className="yk-notice" style={{ fontSize: 12.5 }}>
                  Có <strong>{waitingCards.length}</strong> thẻ (Quên) đang chờ đến đúng thời điểm ôn tiếp theo (
                  {new Date(
                    Math.min(...waitingCards.map((c) => Date.parse(c.scheduling.due))),
                  ).toLocaleTimeString()}
                  ). Yakou không cho ôn sớm hơn lịch FSRS.
                </div>
              ) : null}
              <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="yk-badge">{t.againLabel}: {sessionRatings[1]}</span>
                <span className="yk-badge">{t.hardLabel}: {sessionRatings[2]}</span>
                <span className="yk-badge">{t.goodLabel}: {sessionRatings[3]}</span>
                <span className="yk-badge">{t.easyLabel}: {sessionRatings[4]}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="yk-btn yk-btn-primary"
                  onClick={() => {
                    onToggleFocusMode(false);
                    setView('decks');
                  }}
                >
                  Quay lại bộ thẻ
                </button>
                <button
                  type="button"
                  className="yk-btn"
                  onClick={() => {
                    onToggleFocusMode(false);
                    setView('history');
                  }}
                >
                  Xem lịch sử
                </button>
              </div>
            </div>
          ) : (
            <div className="yk-learn-card" data-testid="study-active-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="yk-badge yk-badge-jlpt">{typeLabels[currentCard.cardType]}</span>
                <div style={{ display: 'flex', gap: 6, fontSize: 11.5, color: 'var(--yk-text-subtle)' }}>
                  {currentNote.jlptLevel ? <span className="yk-badge">{currentNote.jlptLevel}</span> : null}
                  <span>Reps: {currentCard.scheduling.reps}</span>
                  <span>S: {currentCard.scheduling.stability.toFixed(1)}d</span>
                  <span>D: {currentCard.scheduling.difficulty.toFixed(1)}</span>
                </div>
              </div>

              <div style={{ padding: '26px 8px' }}>
                {renderCardFront(currentCard, currentNote, currentDeck.template)}
              </div>

              {!revealed && currentDeck.template.enableTypingCheck ? (
                <form onSubmit={handleCheckTyped} style={{ display: 'flex', gap: 8, maxWidth: 460, width: '100%', margin: '0 auto' }}>
                  <input
                    className="yk-input yk-jp"
                    value={typedInput}
                    onChange={(e) => setTypedInput(e.target.value)}
                    placeholder="Gõ đáp án để kiểm tra (tùy chọn)..."
                    data-testid="study-type-input"
                  />
                  <button type="submit" className="yk-btn" data-testid="study-type-check-btn">
                    Kiểm tra
                  </button>
                </form>
              ) : null}

              {typedFeedback ? (
                <div
                  className={typedFeedback.correct ? 'yk-notice' : 'yk-notice yk-notice-error'}
                  style={{ maxWidth: 520, width: '100%', margin: '0 auto' }}
                  data-testid="study-type-feedback"
                >
                  {typedFeedback.correct ? '✓ Chính xác!' : `Chưa khớp. Gợi ý: ${typedFeedback.expected}`}
                </div>
              ) : null}

              {!revealed ? (
                <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
                  <button
                    type="button"
                    className="yk-btn yk-btn-primary"
                    onClick={() => setRevealed(true)}
                    data-testid="study-show-answer-btn"
                  >
                    {t.showAnswer} (Space)
                  </button>
                </div>
              ) : (
                <div style={{ borderTop: '1px solid var(--yk-border)', paddingTop: 16, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="study-card-back">
                  <div style={{ textAlign: 'center' }}>
                    <div className="yk-jp-serif" style={{ fontSize: 28, fontWeight: 600 }}>
                      {currentNote.headword}
                    </div>
                    <div className="yk-jp" style={{ color: 'var(--yk-accent)', fontSize: 15 }}>
                      {currentNote.reading}
                    </div>
                    {currentDeck.template.showSinoViOnBack && currentNote.sinoVi.length > 0 ? (
                      <div className="yk-provenance">{currentNote.sinoVi.join(' · ')}</div>
                    ) : null}
                  </div>

                  {currentNote.meaningsVi.length > 0 ? (
                    <div className="yk-meaning-vi" style={{ textAlign: 'center', fontSize: 17 }}>
                      {currentNote.meaningsVi.join('; ')}
                    </div>
                  ) : null}
                  {currentDeck.template.showEnglishOnBack && currentNote.meaningsEn.length > 0 ? (
                    <div className="yk-meaning-en" style={{ textAlign: 'center' }}>
                      {currentNote.meaningsEn.join('; ')}
                    </div>
                  ) : null}

                  {currentDeck.template.showExampleSentence && currentNote.sentence ? (
                    <div className="yk-example-box">
                      <div className="yk-jp">{currentNote.sentence}</div>
                      {currentNote.translationVi ? (
                        <div className="yk-meaning-vi" style={{ marginTop: 4, fontSize: 13 }}>
                          {currentNote.translationVi}
                        </div>
                      ) : null}
                      {currentNote.translationEn ? (
                        <div className="yk-meaning-en" style={{ fontSize: 12.5 }}>
                          {currentNote.translationEn}
                        </div>
                      ) : null}
                      {currentNote.translationProvider ? (
                        <div className="yk-provenance">Nguồn dịch: {currentNote.translationProvider}</div>
                      ) : null}
                    </div>
                  ) : null}

                  {currentDeck.template.showSourceContext && currentNote.source?.url && isSafeHttpUrl(currentNote.source.url) ? (
                    <div className="yk-provenance" style={{ textAlign: 'center' }}>
                      {t.sourceLabel}:{' '}
                      <a href={currentNote.source.url} target="_blank" rel="noopener noreferrer" className="yk-link">
                        {currentNote.source.title || currentNote.source.url}
                      </a>
                    </div>
                  ) : null}

                  <div className="yk-learn-rating-row">
                    {([1, 2, 3, 4] as SrsRating[]).map((r) => {
                      const label =
                        r === 1 ? t.againLabel : r === 2 ? t.hardLabel : r === 3 ? t.goodLabel : t.easyLabel;
                      const preview = currentPreviews?.[r];
                      const cls =
                        r === 1
                          ? 'yk-btn yk-btn-danger'
                          : r === 3
                            ? 'yk-btn yk-btn-primary'
                            : 'yk-btn';
                      return (
                        <button
                          key={r}
                          type="button"
                          className={`${cls} yk-learn-rate-btn`}
                          onClick={() => void handleRate(r)}
                          data-testid={`rate-btn-${r}`}
                        >
                          <span>
                            [{r}] {label}
                          </span>
                          <small>{preview?.intervalLabel ?? ''}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}

      {view === 'manage' && activeDeck ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="manage-deck-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="yk-btn yk-btn-sm" onClick={() => setView('decks')}>
              ← Quay lại bộ thẻ
            </button>
            {activeDeck.id !== DEFAULT_DECK_ID ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="yk-btn yk-btn-sm"
                  onClick={() => void handleDeleteDeck(activeDeck.id, 'move-to-default')}
                >
                  Xóa bộ (giữ thẻ)
                </button>
                <button
                  type="button"
                  className="yk-btn yk-btn-sm yk-btn-danger"
                  onClick={() => void handleDeleteDeck(activeDeck.id, 'delete-all')}
                >
                  Xóa bộ &amp; thẻ
                </button>
              </div>
            ) : null}
          </div>

          <div className="yk-entry-card" style={{ gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Cấu hình bộ thẻ &amp; mẫu hiển thị</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
              <label>
                <div className="yk-meaning-label">Tên</div>
                <input className="yk-input" value={editDeckName} onChange={(e) => setEditDeckName(e.target.value)} />
              </label>
              <label>
                <div className="yk-meaning-label">Thẻ mới / ngày</div>
                <input type="number" className="yk-input" value={editDeckDailyNew} onChange={(e) => setEditDeckDailyNew(Number(e.target.value))} />
              </label>
              <label>
                <div className="yk-meaning-label">Ôn tập / ngày</div>
                <input type="number" className="yk-input" value={editDeckDailyReview} onChange={(e) => setEditDeckDailyReview(Number(e.target.value))} />
              </label>
              <label>
                <div className="yk-meaning-label">Mục tiêu / ngày</div>
                <input type="number" className="yk-input" value={editDeckGoal} onChange={(e) => setEditDeckGoal(Number(e.target.value))} />
              </label>
              <label>
                <div className="yk-meaning-label">Retention mục tiêu</div>
                <input type="number" step="0.01" min="0.7" max="0.99" className="yk-input" value={editDeckRetention} onChange={(e) => setEditDeckRetention(Number(e.target.value))} />
              </label>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12.5 }}>
              {ALL_SRS_CARD_TYPES.map((ct) => (
                <label key={ct} style={{ display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={editDeckTypes.includes(ct)}
                    onChange={() => setEditDeckTypes((prev) => toggleTypeInList(prev, ct))}
                  />
                  {typeLabels[ct]}
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12.5 }}>
              <label><input type="checkbox" checked={editTemplate.showFuriganaOnFront} onChange={(e) => setEditTemplate({ ...editTemplate, showFuriganaOnFront: e.target.checked })} /> Hiện Furigana mặt trước</label>
              <label><input type="checkbox" checked={editTemplate.showSinoViOnBack} onChange={(e) => setEditTemplate({ ...editTemplate, showSinoViOnBack: e.target.checked })} /> Hiện Hán Việt mặt sau</label>
              <label><input type="checkbox" checked={editTemplate.showEnglishOnBack} onChange={(e) => setEditTemplate({ ...editTemplate, showEnglishOnBack: e.target.checked })} /> Hiện nghĩa Anh</label>
              <label><input type="checkbox" checked={editTemplate.showExampleSentence} onChange={(e) => setEditTemplate({ ...editTemplate, showExampleSentence: e.target.checked })} /> Hiện câu ví dụ</label>
              <label><input type="checkbox" checked={editTemplate.enableTypingCheck} onChange={(e) => setEditTemplate({ ...editTemplate, enableTypingCheck: e.target.checked })} /> Bật kiểm tra gõ đáp án</label>
            </div>
            <div>
              <button type="button" className="yk-btn yk-btn-primary yk-btn-sm" onClick={() => void handleSaveDeckSettings()}>
                Lưu cấu hình bộ thẻ
              </button>
            </div>
          </div>

          <div className="yk-entry-card" style={{ gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>
              Ghi chú &amp; thẻ trong bộ ({notes.filter((n) => n.deckId === activeDeck.id).length})
            </h2>
            {notes
              .filter((n) => n.deckId === activeDeck.id)
              .map((note) => {
                const noteCards = cards.filter((c) => c.noteId === note.id);
                return (
                  <div key={note.id} className="yk-example-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <strong className="yk-jp-serif" style={{ fontSize: 16 }}>{note.headword}</strong>{' '}
                        <span className="yk-jp" style={{ color: 'var(--yk-text-muted)' }}>({note.reading})</span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        {decks.length > 1 ? (
                          <>
                            <select
                              className="yk-select"
                              style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                              value={moveTargetDeckId}
                              onChange={(e) => setMoveTargetDeckId(e.target.value)}
                            >
                              {decks
                                .filter((d) => d.id !== activeDeck.id)
                                .map((d) => (
                                  <option key={d.id} value={d.id}>
                                    → {d.name}
                                  </option>
                                ))}
                            </select>
                            <button
                              type="button"
                              className="yk-btn yk-btn-sm"
                              onClick={async () => {
                                await moveNotesToDeck(db, [note.id], moveTargetDeckId);
                                await onRefresh();
                                onNotice(`Đã chuyển "${note.headword}" sang bộ thẻ khác (giữ nguyên lịch sử FSRS).`);
                              }}
                            >
                              Chuyển
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="yk-btn yk-btn-sm yk-btn-danger"
                          onClick={async () => {
                            await deleteSrsNote(db, note.id);
                            await onRefresh();
                          }}
                        >
                          Xóa ghi chú
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {noteCards.map((c) => (
                        <span key={c.id} className="yk-badge" style={{ gap: 6 }}>
                          {typeLabels[c.cardType]} (R:{c.scheduling.reps})
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteSrsCard(db, c.id);
                              await onRefresh();
                            }}
                            style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0 }}
                            aria-label={`Delete ${c.cardType}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      ) : null}

      {view === 'history' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="learn-history-panel">
          <div className="yk-entry-card" style={{ gap: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Hoạt động 14 ngày gần nhất</h2>
            <div className="yk-learn-activity-chart">
              {dailyActivity.map((pt) => {
                const heightPct = Math.round((pt.reviews / maxDailyReviews) * 100);
                return (
                  <div key={pt.dayKey} className="yk-learn-bar-col" title={`${pt.dayKey}: ${pt.reviews} lượt (pass ${pt.passRate}%)`}>
                    <div className="yk-learn-bar-wrap">
                      <div className="yk-learn-bar" style={{ height: `${pt.reviews > 0 ? Math.max(10, heightPct) : 0}%` }} />
                    </div>
                    <span className="yk-learn-bar-label">{pt.dayKey.slice(5)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="yk-entry-card" style={{ gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>Lịch sử ôn tập gần đây</h2>
            {reviewLogs.length === 0 ? (
              <div className="yk-provenance">Chưa có lượt ôn tập nào.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {reviewLogs.slice(0, 30).map((log) => {
                  const note = notesById.get(log.noteId);
                  const rLabel =
                    log.rating === 1
                      ? t.againLabel
                      : log.rating === 2
                        ? t.hardLabel
                        : log.rating === 3
                          ? t.goodLabel
                          : t.easyLabel;
                  return (
                    <div
                      key={log.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                        fontSize: 12.5,
                        padding: '6px 10px',
                        borderRadius: 6,
                        background: 'var(--yk-bg-elevated)',
                        border: '1px solid var(--yk-border)',
                      }}
                    >
                      <span>
                        <strong className="yk-jp">{note?.headword ?? log.noteId}</strong> ·{' '}
                        {typeLabels[log.cardType]}
                      </span>
                      <span>
                        <span className="yk-badge">{rLabel}</span> · {log.dayKey} · {log.scheduledDays}d
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
