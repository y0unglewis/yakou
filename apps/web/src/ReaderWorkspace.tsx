import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type TouchEvent,
} from 'react';
import type { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_READER_PREFERENCES,
  getMessages,
  type CreateVocabularyInput,
  type Locale,
  type LookupResponse,
  type ReaderBookmark,
  type ReaderChapter,
  type ReaderDocument,
  type ReaderFontFamily,
  type ReaderFuriganaMode,
  type ReaderMode,
  type ReaderPreferences,
  type ReaderSessionLog,
  type ReaderTheme,
  type ReaderWordOverride,
  type SrsCard,
  type SrsDeck,
  type SrsNote,
  type VocabularyItem,
} from '@yakou/shared-types';
import {
  buildKnowledgeIndex,
  ChapterTokenizer,
  classifyToken,
  computeChapterCoverage,
  parseEpubArchive,
  parsePlainTextDocument,
  parseReaderTransferBundle,
  searchDocumentChapters,
  shouldShowFurigana,
  type DocumentSearchResult,
  type ParsedReaderDocument,
  type ReaderToken,
  type TokenKnowledgeStatus,
} from '@yakou/reader-engine';
import {
  addReaderBookmark,
  deleteReaderBookmark,
  deleteReaderDocument,
  getAllReaderChapters,
  getReaderChapter,
  getReaderPreferences,
  listReaderBookmarks,
  listReaderDocuments,
  listReaderSessions,
  listWordOverrides,
  mineSentenceFromReader,
  recordReadingActivity,
  saveReaderDocument,
  saveReaderPreferences,
  setWordKnownOverride,
  updateReadingProgress,
  type YakouDatabase,
} from '@yakou/storage';
import { DictionaryResultView, makeCandidateKey } from '@yakou/ui';

const EPUB_WORKER_TIMEOUT_MS = 30_000;

async function parseEpubOffMainThread(
  arrayBuffer: ArrayBuffer,
  fallbackTitle: string,
): Promise<ParsedReaderDocument> {
  if (typeof Worker === 'undefined') {
    return parseEpubArchive(new Uint8Array(arrayBuffer), fallbackTitle);
  }
  return new Promise<ParsedReaderDocument>((resolve, reject) => {
    let worker: Worker | null = null;
    let settled = false;
    const reqId = `epub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

    const cleanup = () => {
      clearTimeout(timer);
      if (worker) {
        worker.terminate();
        worker = null;
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('EPUB parsing timed out after 30s (file may be malformed or too complex).'));
    }, EPUB_WORKER_TIMEOUT_MS);

    try {
      worker = new Worker(new URL('./workers/epub.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (
        ev: MessageEvent<
          | { id: string; ok: true; document: ParsedReaderDocument }
          | { id: string; ok: false; error: string }
        >,
      ) => {
        if (settled || ev.data?.id !== reqId) return;
        settled = true;
        cleanup();
        if (ev.data.ok) resolve(ev.data.document);
        else reject(new Error(ev.data.error));
      };
      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(err.message || 'EPUB worker failed unexpectedly.'));
      };
      worker.postMessage({ id: reqId, buffer: arrayBuffer, fallbackTitle }, [arrayBuffer]);
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export interface ReaderWorkspaceProps {
  db: YakouDatabase;
  dictEngine: ShardedDictionaryEngine;
  locale: Locale;
  vocabulary: VocabularyItem[];
  srsNotes: SrsNote[];
  srsCards: SrsCard[];
  decks: SrsDeck[];
  selectedDeckId: string;
  onSelectDeckId: (deckId: string) => void;
  focusMode: boolean;
  onToggleFocusMode: (next: boolean) => void;
  onRefreshAll: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

const MODE_OPTIONS: Array<{ id: ReaderMode; key: 'readerNatural' | 'readerAssisted' | 'readerBilingual' | 'readerChallenge' | 'readerMining' }> = [
  { id: 'natural', key: 'readerNatural' },
  { id: 'assisted', key: 'readerAssisted' },
  { id: 'bilingual', key: 'readerBilingual' },
  { id: 'challenge', key: 'readerChallenge' },
  { id: 'mining', key: 'readerMining' },
];

const STATUS_LABEL: Record<TokenKnowledgeStatus, string> = {
  known: 'Đã biết',
  learning: 'Đang học',
  unknown: 'Chưa biết',
  unrecognized: 'Ngoài từ điển',
};

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins >= 60) {
    return `${Math.floor(mins / 60)}g ${mins % 60}p`;
  }
  if (mins > 0) return `${mins}p ${secs}s`;
  return `${secs}s`;
}

export function ReaderWorkspace(props: ReaderWorkspaceProps) {
  const {
    db,
    dictEngine,
    locale,
    vocabulary,
    srsNotes,
    srsCards,
    decks,
    selectedDeckId,
    onSelectDeckId,
    focusMode,
    onToggleFocusMode,
    onRefreshAll,
    onNotice,
    onError,
  } = props;

  const t = getMessages(locale);
  const tokenizerRef = useRef<ChapterTokenizer | null>(null);
  if (!tokenizerRef.current) {
    tokenizerRef.current = new ChapterTokenizer(dictEngine);
  }

  const [prefs, setPrefs] = useState<ReaderPreferences>(DEFAULT_READER_PREFERENCES);
  const [docs, setDocs] = useState<ReaderDocument[]>([]);
  const [overrides, setOverrides] = useState<ReaderWordOverride[]>([]);
  const [sessions, setSessions] = useState<ReaderSessionLog[]>([]);
  const [activeDoc, setActiveDoc] = useState<ReaderDocument | null>(null);
  const [activeChapter, setActiveChapter] = useState<ReaderChapter | null>(null);
  const [bookmarks, setBookmarks] = useState<ReaderBookmark[]>([]);

  const [tokenizedMap, setTokenizedMap] = useState<Map<number, ReaderToken[]>>(() => new Map());
  const [tokenProgress, setTokenProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());

  const [showPasteForm, setShowPasteForm] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteAuthor, setPasteAuthor] = useState('');
  const [pasteText, setPasteText] = useState('');

  const [showToc, setShowToc] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showCoverage, setShowCoverage] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DocumentSearchResult[]>([]);

  // Inspector state
  const [selectedToken, setSelectedToken] = useState<{
    token: ReaderToken;
    paragraphIndex: number;
    sentence: string;
  } | null>(null);
  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [mineNote, setMineNote] = useState('');
  const [paragraphTranslations, setParagraphTranslations] = useState<
    Record<number, { vi?: string; en?: string; error?: string; loading?: boolean }>
  >({});

  // Active reading time tracking (counts only while tab visible & user active within 60s)
  const activeSecondsBufferRef = useRef(0);
  const lastActivityRef = useRef(Date.now());
  const touchStartXRef = useRef<number | null>(null);

  const savedKeys = useMemo(
    () => new Set(vocabulary.map((v) => makeCandidateKey(v.headword, v.reading))),
    [vocabulary],
  );

  const knowledgeIndex = useMemo(
    () =>
      buildKnowledgeIndex({
        vocabulary,
        srsNotes,
        srsCards,
        overrides,
      }),
    [vocabulary, srsNotes, srsCards, overrides],
  );

  const refreshLibrary = useCallback(async () => {
    const [loadedPrefs, loadedDocs, loadedOv, loadedSess] = await Promise.all([
      getReaderPreferences(db),
      listReaderDocuments(db),
      listWordOverrides(db),
      listReaderSessions(db),
    ]);
    setPrefs(loadedPrefs);
    setDocs(loadedDocs);
    setOverrides(loadedOv);
    setSessions(loadedSess);
  }, [db]);

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary]);

  const updatePrefs = async (patch: Partial<ReaderPreferences>) => {
    const next = await saveReaderPreferences(db, patch);
    setPrefs(next);
  };

  const flushActiveSeconds = useCallback(
    async (docId: string) => {
      const secs = activeSecondsBufferRef.current;
      if (secs <= 0) return;
      activeSecondsBufferRef.current = 0;
      await recordReadingActivity(db, { documentId: docId, activeSecondsDelta: secs });
      setSessions(await listReaderSessions(db));
    },
    [db],
  );

  // Track active reading seconds only when document is open, tab visible, and user active recently
  useEffect(() => {
    if (!activeDoc) return;
    const docId = activeDoc.id;
    const markActive = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('pointerdown', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
    window.addEventListener('scroll', markActive, { passive: true });

    const interval = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastActivityRef.current > 60_000) return;
      activeSecondsBufferRef.current += 5;
      if (activeSecondsBufferRef.current >= 15) {
        void flushActiveSeconds(docId);
      }
    }, 5000);

    return () => {
      clearInterval(interval);
      window.removeEventListener('pointerdown', markActive);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('scroll', markActive);
      void flushActiveSeconds(docId);
    };
  }, [activeDoc, flushActiveSeconds]);

  // Incrementally tokenize the currently loaded chapter
  useEffect(() => {
    if (!activeChapter || !tokenizerRef.current) return;
    const controller = new AbortController();
    const tokenizer = tokenizerRef.current;
    setTokenizedMap(new Map());
    setTokenProgress({ done: 0, total: activeChapter.paragraphs.length });
    setParagraphTranslations({});
    setRevealedKeys(new Set());

    void tokenizer
      .tokenizeChapterIncremental(activeChapter, {
        chunkSize: 6,
        signal: controller.signal,
        onProgress: (done, total, batch) => {
          if (controller.signal.aborted) return;
          setTokenProgress({ done, total });
          setTokenizedMap((prev) => {
            const next = new Map(prev);
            for (const [idx, toks] of batch.entries()) next.set(idx, toks);
            return next;
          });
        },
      })
      .then((all) => {
        if (controller.signal.aborted || !activeDoc) return;
        let encountered = 0;
        for (const toks of all.values()) {
          encountered += toks.filter((tk) => tk.isJapanese).length;
        }
        if (encountered > 0) {
          void recordReadingActivity(db, {
            documentId: activeDoc.id,
            activeSecondsDelta: 0,
            wordsEncounteredDelta: encountered,
          });
        }
      });

    return () => controller.abort();
  }, [activeChapter, activeDoc, db]);

  const openDocument = useCallback(
    async (doc: ReaderDocument, targetChapterIndex?: number) => {
      const chIdx = Math.max(
        0,
        Math.min(Math.max(0, doc.chapterCount - 1), targetChapterIndex ?? doc.progress.chapterIndex),
      );
      const chapter = await getReaderChapter(db, doc.id, chIdx);
      if (!chapter) {
        onError('Không tìm thấy nội dung chương trong bộ nhớ cục bộ.');
        return;
      }
      const updated = await updateReadingProgress(db, doc.id, {
        chapterIndex: chIdx,
        paragraphIndex: targetChapterIndex !== undefined ? 0 : doc.progress.paragraphIndex,
      });
      setActiveDoc(updated ?? doc);
      setActiveChapter(chapter);
      setBookmarks(await listReaderBookmarks(db, doc.id));
      setSelectedToken(null);
      setLookupRes(null);
      setSearchResults([]);
      await refreshLibrary();
    },
    [db, onError, refreshLibrary],
  );

  const navigateChapter = useCallback(
    async (nextIdx: number, markCurrentDone = false) => {
      if (!activeDoc) return;
      if (nextIdx < 0 || nextIdx >= activeDoc.chapterCount) return;
      if (markCurrentDone) {
        await updateReadingProgress(db, activeDoc.id, {
          chapterIndex: activeDoc.progress.chapterIndex,
          paragraphIndex: 0,
          markChapterCompleted: true,
        });
        await recordReadingActivity(db, {
          documentId: activeDoc.id,
          activeSecondsDelta: 0,
          chaptersCompletedDelta: 1,
        });
      }
      await openDocument(activeDoc, nextIdx);
    },
    [activeDoc, db, openDocument],
  );

  // Keyboard chapter navigation when not typing
  useEffect(() => {
    if (!activeDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'Escape' && focusMode) {
        onToggleFocusMode(false);
        return;
      }
      if (e.key === 'ArrowRight') {
        void navigateChapter(activeDoc.progress.chapterIndex + 1, true);
      } else if (e.key === 'ArrowLeft') {
        void navigateChapter(activeDoc.progress.chapterIndex - 1, false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDoc, focusMode, navigateChapter, onToggleFocusMode]);

  const handlePasteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const parsed = parsePlainTextDocument({
        title: pasteTitle.trim() || 'Văn bản tiếng Nhật',
        author: pasteAuthor.trim() || undefined,
        text: pasteText,
        format: 'paste',
      });
      const saved = await saveReaderDocument(db, parsed);
      setPasteTitle('');
      setPasteAuthor('');
      setPasteText('');
      setShowPasteForm(false);
      await refreshLibrary();
      onNotice(`Đã lưu "${saved.title}" (${saved.chapterCount} chương).`);
      await openDocument(saved, 0);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportTxt = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parsePlainTextDocument({
        title: file.name.replace(/\.txt$/i, ''),
        text,
        format: 'txt',
      });
      const saved = await saveReaderDocument(db, parsed);
      await refreshLibrary();
      onNotice(`Đã nhập TXT "${saved.title}" (${saved.chapterCount} chương).`);
      await openDocument(saved, 0);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const handleImportEpub = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fallbackTitle = file.name.replace(/\.epub$/i, '');
    try {
      const arrayBuffer = await file.arrayBuffer();
      const parsed = await parseEpubOffMainThread(arrayBuffer, fallbackTitle);
      const saved = await saveReaderDocument(db, parsed);
      await refreshLibrary();
      onNotice(`Đã nhập EPUB "${saved.title}" (${saved.chapterCount} chương).`);
      await openDocument(saved, 0);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const handleImportTransfer = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseReaderTransferBundle(text);
      const saved = await saveReaderDocument(db, parsed);
      await refreshLibrary();
      onNotice(`Đã nhận văn bản từ Extension: "${saved.title}".`);
      await openDocument(saved, 0);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    await deleteReaderDocument(db, docId);
    if (activeDoc?.id === docId) {
      setActiveDoc(null);
      setActiveChapter(null);
    }
    await refreshLibrary();
    onNotice('Đã xóa tài liệu cục bộ.');
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeDoc || !searchQuery.trim()) return;
    const allChapters = await getAllReaderChapters(db, activeDoc.id);
    setSearchResults(searchDocumentChapters(allChapters, searchQuery, 40));
  };

  const handleBookmarkCurrent = async () => {
    if (!activeDoc || !activeChapter) return;
    const pIdx = activeDoc.progress.paragraphIndex;
    const para = activeChapter.paragraphs[pIdx] ?? activeChapter.paragraphs[0];
    await addReaderBookmark(db, {
      documentId: activeDoc.id,
      chapterIndex: activeChapter.index,
      paragraphIndex: para?.index ?? 0,
      excerpt: para?.text.slice(0, 140) ?? activeChapter.title,
    });
    setBookmarks(await listReaderBookmarks(db, activeDoc.id));
    onNotice('Đã thêm dấu trang.');
  };

  const handleTokenClick = async (token: ReaderToken, paragraphIndex: number, sentence: string) => {
    lastActivityRef.current = Date.now();
    const tokenKey = `${paragraphIndex}:${token.start}:${token.surface}`;
    if (prefs.mode === 'challenge' || prefs.furiganaMode === 'none') {
      setRevealedKeys((prev) => new Set(prev).add(tokenKey));
    }
    setSelectedToken({ token, paragraphIndex, sentence });
    setMineNote('');
    setLookingUp(true);
    const res = await dictEngine.lookup(token.baseForm || token.surface, { limit: 5 });
    setLookupRes(res);
    setLookingUp(false);
    if (activeDoc) {
      const updated = await updateReadingProgress(db, activeDoc.id, {
        chapterIndex: activeChapter?.index ?? 0,
        paragraphIndex,
        scrollRatio:
          activeChapter && activeChapter.paragraphs.length > 0
            ? (paragraphIndex + 1) / activeChapter.paragraphs.length
            : 0,
      });
      if (updated) setActiveDoc(updated);
    }
  };

  const handleManualOverride = async (status: 'known' | 'unknown') => {
    if (!selectedToken) return;
    const hw = lookupRes?.candidates[0]?.entry.headword ?? selectedToken.token.baseForm ?? selectedToken.token.surface;
    const reading = lookupRes?.candidates[0]?.entry.reading ?? selectedToken.token.reading ?? hw;
    await setWordKnownOverride(db, { headword: hw, reading, status });
    setOverrides(await listWordOverrides(db));
    onNotice(
      status === 'known'
        ? `Đã đánh dấu "${hw}" là đã biết (không ảnh hưởng lịch sử FSRS).`
        : `Đã đánh dấu "${hw}" là chưa biết.`,
    );
  };

  const handleMineCandidate = async (input: CreateVocabularyInput, addToDeck: boolean) => {
    if (!activeDoc || !activeChapter || !selectedToken) return;
    const pTrans = paragraphTranslations[selectedToken.paragraphIndex];
    const res = await mineSentenceFromReader(db, {
      candidate: input,
      sentence: input.sentence || selectedToken.sentence,
      translationVi: pTrans?.vi,
      translationEn: pTrans?.en,
      translationProvider: pTrans?.vi || pTrans?.en ? 'chrome-built-in-translator' : undefined,
      documentId: activeDoc.id,
      documentTitle: activeDoc.title,
      chapterIndex: activeChapter.index,
      chapterTitle: activeChapter.title,
      paragraphIndex: selectedToken.paragraphIndex,
      notes: mineNote.trim() || undefined,
      ...(addToDeck ? { addToDeckId: selectedDeckId } : {}),
    });
    await recordReadingActivity(db, {
      documentId: activeDoc.id,
      activeSecondsDelta: 0,
      wordsSavedDelta: res.createdNewVocab ? 1 : 0,
    });
    await onRefreshAll();
    setSessions(await listReaderSessions(db));
    if (res.appendedSentence) {
      onNotice(
        `Đã bổ sung câu mới vào "${res.item.headword}" (giữ nguyên ghi chú & lịch sử FSRS)${addToDeck ? ` · +${res.addedToDeckCards} thẻ` : ''}.`,
      );
    } else if (res.createdNewVocab) {
      onNotice(
        `Đã lưu "${res.item.headword}" từ "${activeDoc.title}"${addToDeck ? ` · +${res.addedToDeckCards} thẻ` : ''}.`,
      );
    } else {
      onNotice(
        `Từ "${res.item.headword}" đã có câu này${addToDeck ? ` · +${res.addedToDeckCards} thẻ` : ''}.`,
      );
    }
  };

  // On-demand single-paragraph translation using Chrome Built-in Translator ONLY (no Gemini key in web!)
  const handleTranslateParagraph = async (paragraphIndex: number, text: string) => {
    setParagraphTranslations((prev) => ({
      ...prev,
      [paragraphIndex]: { loading: true },
    }));
    try {
      const { ChromeBuiltInProvider } = await import('@yakou/translation-engine');
      const provider = new ChromeBuiltInProvider();
      const availVi = await provider.checkAvailability('vi');
      if (availVi.status === 'unavailable-browser') {
        setParagraphTranslations((prev) => ({
          ...prev,
          [paragraphIndex]: {
            error: 'Trình duyệt này chưa hỗ trợ Chrome Built-in Translator API (chỉ đọc từ điển cục bộ).',
          },
        }));
        return;
      }
      const res = await provider.translate(
        {
          text,
          sourceLanguage: 'ja',
          targets: ['vi', 'en'],
          operation: 'translate',
          userConsentedToExternalTransfer: false,
        },
        { requireUserActivation: true },
      );
      provider.destroy();
      setParagraphTranslations((prev) => ({
        ...prev,
        [paragraphIndex]: {
          vi: res.translationVi,
          en: res.translationEn,
          ...(res.partialErrors
            ? { error: Object.entries(res.partialErrors).map(([k, v]) => `ja→${k}: ${v}`).join(' | ') }
            : {}),
        },
      }));
    } catch (err) {
      setParagraphTranslations((prev) => ({
        ...prev,
        [paragraphIndex]: {
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  const coverage = useMemo(() => {
    if (tokenizedMap.size === 0) return null;
    return computeChapterCoverage([...tokenizedMap.values()], knowledgeIndex);
  }, [tokenizedMap, knowledgeIndex]);

  const analyticsSummary = useMemo(() => {
    const totalSeconds = sessions.reduce((s, x) => s + x.activeSeconds, 0);
    const totalChapters = sessions.reduce((s, x) => s + x.chaptersCompleted, 0);
    const totalEncountered = sessions.reduce((s, x) => s + x.wordsEncountered, 0);
    const totalSaved = sessions.reduce((s, x) => s + x.wordsSaved, 0);
    return { totalSeconds, totalChapters, totalEncountered, totalSaved };
  }, [sessions]);

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };
  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    if (touchStartXRef.current === null || !activeDoc) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
    const dx = endX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (Math.abs(dx) < 70) return;
    if (prefs.writingMode === 'vertical') {
      if (dx > 70) void navigateChapter(activeDoc.progress.chapterIndex + 1, true);
      else void navigateChapter(activeDoc.progress.chapterIndex - 1, false);
    } else {
      if (dx < -70) void navigateChapter(activeDoc.progress.chapterIndex + 1, true);
      else void navigateChapter(activeDoc.progress.chapterIndex - 1, false);
    }
  };

  // --- LIBRARY VIEW ---
  if (!activeDoc || !activeChapter) {
    return (
      <section data-testid="reader-library" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <header className="yk-studio-page-header" style={{ marginBottom: 0 }}>
          <h1 className="yk-studio-page-title">{t.navReader}</h1>
          <p className="yk-studio-page-sub">
            Thư viện đọc tiếng Nhật cục bộ (dán văn bản, TXT, EPUB không DRM) với tách từ theo chương, Furigana thích ứng &amp; khai thác câu vào FSRS.
          </p>
        </header>

        <div className="yk-entry-card" style={{ gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="yk-btn yk-btn-primary yk-btn-sm"
              onClick={() => setShowPasteForm((v) => !v)}
              data-testid="reader-paste-toggle"
            >
              + Dán văn bản / Bài viết
            </button>
            <label className="yk-btn yk-btn-sm" style={{ cursor: 'pointer' }}>
              Nhập tệp TXT
              <input
                type="file"
                accept=".txt,text/plain"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportTxt(e)}
                data-testid="reader-import-txt"
              />
            </label>
            <label className="yk-btn yk-btn-sm" style={{ cursor: 'pointer' }}>
              Nhập EPUB (không DRM)
              <input
                type="file"
                accept=".epub,application/epub+zip"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportEpub(e)}
                data-testid="reader-import-epub"
              />
            </label>
            <label className="yk-btn yk-btn-sm" style={{ cursor: 'pointer' }}>
              Nhận tệp từ Extension
              <input
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportTransfer(e)}
                data-testid="reader-import-transfer"
              />
            </label>
          </div>
          <div className="yk-provenance">
            Chỉ nhập nội dung thuộc sở hữu của bạn hoặc có giấy phép phù hợp. Yakou không vượt DRM, không cào web có trả phí và không tải tài nguyên ngoài.
          </div>
        </div>

        {showPasteForm ? (
          <form onSubmit={(e) => void handlePasteSubmit(e)} className="yk-entry-card" style={{ gap: 10 }} data-testid="reader-paste-form">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
              <label>
                <div className="yk-meaning-label">Tiêu đề</div>
                <input className="yk-input" value={pasteTitle} onChange={(e) => setPasteTitle(e.target.value)} placeholder="Ví dụ: 夜行列車" data-testid="reader-paste-title" />
              </label>
              <label>
                <div className="yk-meaning-label">Tác giả (tùy chọn)</div>
                <input className="yk-input" value={pasteAuthor} onChange={(e) => setPasteAuthor(e.target.value)} placeholder="Tác giả" />
              </label>
            </div>
            <label>
              <div className="yk-meaning-label">Nội dung tiếng Nhật</div>
              <textarea className="yk-textarea yk-jp" rows={6} value={pasteText} onChange={(e) => setPasteText(e.target.value)} placeholder="Dán văn bản tiếng Nhật..." data-testid="reader-paste-text" />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="submit" className="yk-btn yk-btn-primary yk-btn-sm" data-testid="reader-paste-submit">Lưu &amp; mở đọc</button>
              <button type="button" className="yk-btn yk-btn-sm" onClick={() => setShowPasteForm(false)}>{t.cancel}</button>
            </div>
          </form>
        ) : null}

        {docs.length === 0 ? (
          <div className="yk-empty-state">
            <strong>Thư viện đang trống</strong>
            <span>Dán một đoạn văn tiếng Nhật hoặc nhập tệp TXT / EPUB không DRM để bắt đầu đọc.</span>
          </div>
        ) : (
          <div className="yk-learn-deck-grid">
            {docs.map((doc) => (
              <article key={doc.id} className="yk-entry-card" style={{ gap: 8 }} data-testid="reader-doc-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 16 }}>{doc.title}</div>
                    {doc.author ? <div className="yk-provenance">{doc.author}</div> : null}
                  </div>
                  <span className="yk-badge">{doc.format.toUpperCase()}</span>
                </div>
                <div className="yk-provenance">
                  {doc.chapterCount} chương · {doc.totalChars.toLocaleString()} ký tự · Tiến độ: {doc.progress.percentComplete}%
                </div>
                <div className="yk-learn-progress-track">
                  <div className="yk-learn-progress-fill" style={{ width: `${doc.progress.percentComplete}%` }} />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="yk-btn yk-btn-primary yk-btn-sm" onClick={() => void openDocument(doc)} data-testid="reader-resume-btn">
                    {doc.progress.percentComplete > 0 ? 'Đọc tiếp' : 'Mở đọc'}
                  </button>
                  <button type="button" className="yk-btn yk-btn-sm yk-btn-danger" onClick={() => void handleDeleteDoc(doc.id)}>
                    {t.delete}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}

        <div className="yk-entry-card" style={{ gap: 8 }} data-testid="reader-analytics">
          <h2 style={{ margin: 0, fontSize: 16 }}>Thống kê đọc cục bộ</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13 }}>
            <span>Thời gian đọc tích cực: <strong>{formatDuration(analyticsSummary.totalSeconds)}</strong></span>
            <span>Chương hoàn thành: <strong>{analyticsSummary.totalChapters}</strong></span>
            <span>Từ gặp qua: <strong>{analyticsSummary.totalEncountered.toLocaleString()}</strong></span>
            <span>Từ đã lưu từ Reader: <strong>{analyticsSummary.totalSaved}</strong></span>
          </div>
          <div className="yk-provenance">
            Chỉ đếm thời gian khi tab đang hiển thị và có tương tác gần đây.
          </div>
        </div>
      </section>
    );
  }

  // --- ACTIVE READER VIEW ---
  const selectedTopCandidate = lookupRes?.candidates[0];
  const selectedTokenStatus = selectedToken ? classifyToken(selectedToken.token, knowledgeIndex) : null;

  return (
    <section
      data-testid="reader-stage"
      className="yk-reader-stage"
      data-reader-theme={prefs.theme}
    >
      <div className="yk-reader-toolbar">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className="yk-btn yk-btn-sm"
            onClick={() => {
              onToggleFocusMode(false);
              setActiveDoc(null);
              setActiveChapter(null);
            }}
          >
            ← Thư viện
          </button>
          <button type="button" className="yk-btn yk-btn-sm" onClick={() => setShowToc((v) => !v)} data-testid="reader-toc-btn">
            Mục lục ({activeChapter.index + 1}/{activeDoc.chapterCount})
          </button>
          <select
            className="yk-select"
            style={{ width: 'auto', padding: '5px 8px', fontSize: 12.5 }}
            value={prefs.mode}
            onChange={(e) => void updatePrefs({ mode: e.target.value as ReaderMode })}
            aria-label="Reading mode"
            data-testid="reader-mode-select"
          >
            {MODE_OPTIONS.map((m) => (
              <option key={m.id} value={m.id}>{t[m.key]}</option>
            ))}
          </select>
          <select
            className="yk-select"
            style={{ width: 'auto', padding: '5px 8px', fontSize: 12.5 }}
            value={prefs.furiganaMode}
            onChange={(e) => void updatePrefs({ furiganaMode: e.target.value as ReaderFuriganaMode })}
            aria-label="Furigana mode"
            data-testid="reader-furigana-select"
          >
            <option value="always">Furigana: Luôn hiện</option>
            <option value="unknown">Furigana: Từ chưa biết</option>
            <option value="hide-mastered">Furigana: Ẩn từ đã thuộc</option>
            <option value="none">Furigana: Ẩn tất cả</option>
          </select>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleBookmarkCurrent()} data-testid="reader-bookmark-btn">
            Dấu trang
          </button>
          <button type="button" className="yk-btn yk-btn-sm" onClick={() => setShowCoverage((v) => !v)} data-testid="reader-coverage-btn">
            {coverage ? `Bao phủ ~${coverage.approximateCoveragePct}%` : 'Bao phủ'}
          </button>
          <button type="button" className="yk-btn yk-btn-sm" onClick={() => setShowSettings((v) => !v)} data-testid="reader-settings-btn">
            Hiển thị
          </button>
          <button
            type="button"
            className={focusMode ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
            onClick={() => onToggleFocusMode(!focusMode)}
            data-testid="reader-fullscreen-btn"
          >
            {focusMode ? 'Thoát tập trung' : 'Toàn màn hình'}
          </button>
        </div>
      </div>

      {showSettings ? (
        <div className="yk-entry-card" style={{ gap: 10 }} data-testid="reader-settings-panel">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            <label>
              <div className="yk-meaning-label">Chiều chữ</div>
              <select
                className="yk-select"
                value={prefs.writingMode}
                onChange={(e) => void updatePrefs({ writingMode: e.target.value as 'horizontal' | 'vertical' })}
                data-testid="reader-writing-mode-select"
              >
                <option value="horizontal">Ngang (Yokogaki)</option>
                <option value="vertical">Dọc (Tategaki)</option>
              </select>
            </label>
            <label>
              <div className="yk-meaning-label">Chủ đề đọc</div>
              <select
                className="yk-select"
                value={prefs.theme}
                onChange={(e) => void updatePrefs({ theme: e.target.value as ReaderTheme })}
                data-testid="reader-theme-select"
              >
                <option value="midnight">Đêm (Midnight)</option>
                <option value="ivory">Sáng (Ivory)</option>
                <option value="sepia">Giấy cũ (Sepia)</option>
              </select>
            </label>
            <label>
              <div className="yk-meaning-label">Phông chữ Nhật</div>
              <select
                className="yk-select"
                value={prefs.fontFamily}
                onChange={(e) => void updatePrefs({ fontFamily: e.target.value as ReaderFontFamily })}
              >
                <option value="serif">Mincho / Serif</option>
                <option value="sans">Gothic / Sans</option>
              </select>
            </label>
            <label>
              <div className="yk-meaning-label">Cỡ chữ ({prefs.fontSizePx}px)</div>
              <input type="range" min={14} max={32} value={prefs.fontSizePx} onChange={(e) => void updatePrefs({ fontSizePx: Number(e.target.value) })} />
            </label>
            <label>
              <div className="yk-meaning-label">Giãn dòng ({prefs.lineHeight})</div>
              <input type="range" min={1.4} max={2.5} step={0.1} value={prefs.lineHeight} onChange={(e) => void updatePrefs({ lineHeight: Number(e.target.value) })} />
            </label>
            <label>
              <div className="yk-meaning-label">Độ rộng ({prefs.maxWidthPx}px)</div>
              <input type="range" min={480} max={1100} step={20} value={prefs.maxWidthPx} onChange={(e) => void updatePrefs({ maxWidthPx: Number(e.target.value) })} />
            </label>
          </div>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5 }}>
            <input type="checkbox" checked={prefs.highlightUnknown} onChange={(e) => void updatePrefs({ highlightUnknown: e.target.checked })} />
            Gạch chân nhẹ từ chưa biết (chế độ Đọc hỗ trợ / Khai thác từ)
          </label>
        </div>
      ) : null}

      {showToc ? (
        <div className="yk-entry-card" style={{ gap: 10 }} data-testid="reader-toc-panel">
          <form onSubmit={(e) => void handleSearch(e)} style={{ display: 'flex', gap: 8 }}>
            <input className="yk-input yk-jp" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Tìm trong toàn bộ tài liệu..." data-testid="reader-search-input" />
            <button type="submit" className="yk-btn yk-btn-sm" data-testid="reader-search-btn">Tìm</button>
          </form>
          {searchResults.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto' }}>
              {searchResults.map((r, i) => (
                <button
                  key={`${r.chapterIndex}-${r.paragraphIndex}-${i}`}
                  type="button"
                  className="yk-btn yk-btn-sm"
                  style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                  onClick={() => {
                    void openDocument(activeDoc, r.chapterIndex);
                    setShowToc(false);
                  }}
                >
                  <strong>{r.chapterTitle}:</strong> {r.excerpt}
                </button>
              ))}
            </div>
          ) : null}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
            {activeDoc.chapters.map((ch) => (
              <button
                key={ch.id}
                type="button"
                className={ch.index === activeChapter.index ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
                style={{ justifyContent: 'space-between' }}
                onClick={() => {
                  void navigateChapter(ch.index, false);
                  setShowToc(false);
                }}
              >
                <span>{ch.title}</span>
                <span>{ch.charCount.toLocaleString()} chữ</span>
              </button>
            ))}
          </div>
          {bookmarks.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div className="yk-meaning-label">Dấu trang ({bookmarks.length})</div>
              {bookmarks.map((bm) => (
                <div key={bm.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                  <button
                    type="button"
                    className="yk-link"
                    style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: 0 }}
                    onClick={() => {
                      void openDocument(activeDoc, bm.chapterIndex);
                      setShowToc(false);
                    }}
                  >
                    Chương {bm.chapterIndex + 1}: {bm.excerpt}
                  </button>
                  <button type="button" className="yk-btn yk-btn-sm yk-btn-danger" onClick={async () => { await deleteReaderBookmark(db, bm.id); setBookmarks(await listReaderBookmarks(db, activeDoc.id)); }}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {showCoverage && coverage ? (
        <div className="yk-entry-card" style={{ gap: 8 }} data-testid="reader-coverage-panel">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13 }}>
            <span>Bao phủ ước tính: <strong>~{coverage.approximateCoveragePct}%</strong></span>
            <span>Đã biết: <strong>{coverage.knownTokens}</strong></span>
            <span>Đang học: <strong>{coverage.learningTokens}</strong></span>
            <span>Chưa biết: <strong>{coverage.unknownTokens}</strong></span>
            <span>Ngoài từ điển: <strong>{coverage.unrecognizedTokens}</strong></span>
          </div>
          <div className="yk-provenance">{coverage.disclaimer}</div>
          {coverage.uniqueUnknownWords.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {coverage.uniqueUnknownWords.slice(0, 18).map((u) => (
                <span key={`${u.baseForm}-${u.reading}`} className="yk-badge yk-jp">
                  {u.baseForm} ({u.count})
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="yk-reader-layout">
        <div
          className={`yk-reader-canvas ${prefs.writingMode === 'vertical' ? 'is-vertical' : ''} ${prefs.fontFamily === 'serif' ? 'yk-jp-serif' : 'yk-jp'}`}
          data-testid="reader-canvas"
          data-writing-mode={prefs.writingMode}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          style={{
            fontSize: prefs.fontSizePx,
            lineHeight: prefs.lineHeight,
            ...(prefs.writingMode === 'horizontal' ? { maxWidth: prefs.maxWidthPx } : {}),
          }}
        >
          <div className="yk-reader-chapter-head">
            <h2 style={{ margin: 0, fontSize: '1.25em' }}>{activeChapter.title}</h2>
            {tokenProgress.done < tokenProgress.total ? (
              <span className="yk-provenance">
                Đang tách từ {tokenProgress.done}/{tokenProgress.total} đoạn...
              </span>
            ) : null}
          </div>

          {activeChapter.paragraphs.map((p) => {
            const tokens = tokenizedMap.get(p.index);
            const pTrans = paragraphTranslations[p.index];
            const Tag = p.headingLevel === 1 ? 'h2' : p.headingLevel === 2 ? 'h3' : 'p';

            return (
              <div key={p.index} className="yk-reader-para-block" data-paragraph-index={p.index}>
                <Tag className="yk-reader-para">
                  {!tokens
                    ? p.text
                    : tokens.map((tok, tIdx) => {
                        if (!tok.isJapanese) {
                          return <span key={tIdx}>{tok.surface}</span>;
                        }
                        const status = classifyToken(tok, knowledgeIndex);
                        const tokenKey = `${p.index}:${tok.start}:${tok.surface}`;
                        const showFuri = shouldShowFurigana({
                          token: tok,
                          status,
                          furiganaMode: prefs.furiganaMode,
                          readingMode: prefs.mode,
                          revealed: revealedKeys.has(tokenKey),
                        });
                        const highlight =
                          prefs.highlightUnknown &&
                          (prefs.mode === 'assisted' || prefs.mode === 'mining') &&
                          status === 'unknown';

                        return (
                          <button
                            key={tIdx}
                            type="button"
                            className={`yk-reader-token ${highlight ? 'is-unknown' : ''} ${status === 'learning' && prefs.mode === 'mining' ? 'is-learning' : ''} ${selectedToken?.paragraphIndex === p.index && selectedToken.token.start === tok.start ? 'is-selected' : ''}`}
                            onClick={() => void handleTokenClick(tok, p.index, p.text)}
                            data-testid="reader-token"
                            data-status={status}
                          >
                            {showFuri && tok.ruby ? (
                              <ruby>
                                {tok.ruby.map((seg, sIdx) =>
                                  seg.reading ? (
                                    <span key={sIdx}>
                                      {seg.text}
                                      <rt>{seg.reading}</rt>
                                    </span>
                                  ) : (
                                    <span key={sIdx}>{seg.text}</span>
                                  ),
                                )}
                              </ruby>
                            ) : (
                              tok.surface
                            )}
                          </button>
                        );
                      })}
                </Tag>

                {prefs.mode === 'bilingual' ? (
                  <div className="yk-reader-bilingual-row">
                    {!pTrans?.vi && !pTrans?.en ? (
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm"
                        disabled={Boolean(pTrans?.loading)}
                        onClick={() => void handleTranslateParagraph(p.index, p.text)}
                      >
                        {pTrans?.loading ? 'Đang dịch...' : 'Dịch đoạn này (Built-in)'}
                      </button>
                    ) : null}
                    {pTrans?.vi ? <div className="yk-meaning-vi" style={{ fontSize: 13.5 }}>{pTrans.vi}</div> : null}
                    {pTrans?.en ? <div className="yk-meaning-en" style={{ fontSize: 12.5 }}>{pTrans.en}</div> : null}
                    {pTrans?.error ? <div className="yk-provenance" style={{ color: 'var(--yk-danger)' }}>{pTrans.error}</div> : null}
                  </div>
                ) : null}
              </div>
            );
          })}

          <div className="yk-reader-chapter-nav">
            <button
              type="button"
              className="yk-btn yk-btn-sm"
              disabled={activeChapter.index === 0}
              onClick={() => void navigateChapter(activeChapter.index - 1, false)}
            >
              ← Chương trước
            </button>
            <button
              type="button"
              className="yk-btn yk-btn-primary yk-btn-sm"
              disabled={activeChapter.index >= activeDoc.chapterCount - 1}
              onClick={() => void navigateChapter(activeChapter.index + 1, true)}
              data-testid="reader-next-chapter-btn"
            >
              Chương tiếp →
            </button>
          </div>
        </div>

        {selectedToken ? (
          <aside className="yk-reader-inspector" data-testid="reader-inspector">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong className="yk-jp" style={{ fontSize: 16 }}>
                  {selectedToken.token.baseForm || selectedToken.token.surface}
                </strong>
                {selectedTokenStatus ? (
                  <span className="yk-badge" data-testid="reader-token-status">
                    {STATUS_LABEL[selectedTokenStatus]}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                onClick={() => {
                  setSelectedToken(null);
                  setLookupRes(null);
                }}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleManualOverride('known')} data-testid="reader-mark-known-btn">
                {t.markKnown}
              </button>
              <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleManualOverride('unknown')} data-testid="reader-mark-unknown-btn">
                {t.markUnknown}
              </button>
            </div>

            <div className="yk-example-box" style={{ fontSize: 12.5 }}>
              <div className="yk-meaning-label">Câu ngữ cảnh</div>
              <div className="yk-jp">{selectedToken.sentence}</div>
              <div className="yk-provenance" style={{ marginTop: 4 }}>
                {activeDoc.title} · {activeChapter.title} (đoạn {selectedToken.paragraphIndex + 1})
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input
                className="yk-input"
                value={mineNote}
                onChange={(e) => setMineNote(e.target.value)}
                placeholder="Ghi chú cá nhân (tùy chọn)..."
              />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  className="yk-select"
                  style={{ flex: 1, minWidth: 120, padding: '5px 8px', fontSize: 12 }}
                  value={selectedDeckId}
                  onChange={(e) => onSelectDeckId(e.target.value)}
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
                {selectedTopCandidate ? (
                  <>
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      onClick={() =>
                        void handleMineCandidate(
                          {
                            dictionaryId: selectedTopCandidate.entry.id,
                            headword: selectedTopCandidate.entry.headword,
                            reading: selectedTopCandidate.entry.reading,
                            meaningsVi: selectedTopCandidate.entry.senses.flatMap((s) => s.meaningsVi).filter(Boolean),
                            viStatus: selectedTopCandidate.entry.senses[0]?.viStatus ?? 'unavailable',
                            meaningsEn: selectedTopCandidate.entry.senses.flatMap((s) => s.meaningsEn).slice(0, 8),
                            sinoVi: selectedTopCandidate.kanjiDetails.flatMap((k) =>
                              k.sinoVi.length > 0 ? [`${k.character}:${k.sinoVi[0]}`] : [],
                            ),
                            pos: selectedTopCandidate.entry.pos.slice(0, 6),
                            jlptLevel: selectedTopCandidate.entry.jlptLevel,
                            sentence: selectedToken.sentence,
                            tags: ['reader'],
                          },
                          false,
                        )
                      }
                      data-testid="reader-mine-sentence-btn"
                    >
                      Lưu câu
                    </button>
                    <button
                      type="button"
                      className="yk-btn yk-btn-primary yk-btn-sm"
                      onClick={() =>
                        void handleMineCandidate(
                          {
                            dictionaryId: selectedTopCandidate.entry.id,
                            headword: selectedTopCandidate.entry.headword,
                            reading: selectedTopCandidate.entry.reading,
                            meaningsVi: selectedTopCandidate.entry.senses.flatMap((s) => s.meaningsVi).filter(Boolean),
                            viStatus: selectedTopCandidate.entry.senses[0]?.viStatus ?? 'unavailable',
                            meaningsEn: selectedTopCandidate.entry.senses.flatMap((s) => s.meaningsEn).slice(0, 8),
                            sinoVi: selectedTopCandidate.kanjiDetails.flatMap((k) =>
                              k.sinoVi.length > 0 ? [`${k.character}:${k.sinoVi[0]}`] : [],
                            ),
                            pos: selectedTopCandidate.entry.pos.slice(0, 6),
                            jlptLevel: selectedTopCandidate.entry.jlptLevel,
                            sentence: selectedToken.sentence,
                            tags: ['reader'],
                          },
                          true,
                        )
                      }
                      data-testid="reader-add-to-deck-btn"
                    >
                      Lưu &amp; vào bộ thẻ
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            {lookingUp ? (
              <div className="yk-provenance">Đang tra từ điển cục bộ...</div>
            ) : lookupRes ? (
              <DictionaryResultView
                response={lookupRes}
                locale={locale}
                showFurigana
                showSinoVi
                showEnglish
                compact
                savedKeys={savedKeys}
                contextSentence={selectedToken.sentence}
                onSaveCandidate={(inp) => handleMineCandidate(inp, false)}
              />
            ) : null}
          </aside>
        ) : null}
      </div>
    </section>
  );
}
