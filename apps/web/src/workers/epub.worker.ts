/// <reference lib="webworker" />
import { parseEpubArchive, type ParsedReaderDocument } from '@yakou/reader-engine';

interface EpubWorkerRequest {
  id: string;
  buffer: ArrayBuffer;
  fallbackTitle: string;
}

type EpubWorkerResponse =
  | { id: string; ok: true; document: ParsedReaderDocument }
  | { id: string; ok: false; error: string };

self.addEventListener('message', (event: MessageEvent<EpubWorkerRequest>) => {
  const { id, buffer, fallbackTitle } = event.data ?? {};
  if (!id || !(buffer instanceof ArrayBuffer)) {
    const errRes: EpubWorkerResponse = {
      id: typeof id === 'string' ? id : 'unknown',
      ok: false,
      error: 'Invalid EPUB worker request payload.',
    };
    self.postMessage(errRes);
    return;
  }

  try {
    const document = parseEpubArchive(new Uint8Array(buffer), fallbackTitle || 'EPUB Book');
    const okRes: EpubWorkerResponse = { id, ok: true, document };
    self.postMessage(okRes);
  } catch (err) {
    const errRes: EpubWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(errRes);
  }
});
