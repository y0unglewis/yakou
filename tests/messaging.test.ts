import { describe, expect, it } from 'vitest';
import {
  isSafeHttpUrl,
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
} from '@yakou/shared-types';

describe('Runtime message validation', () => {
  it('accepts valid LOOKUP_TEXT and SAVE_VOCAB messages', () => {
    expect(
      RuntimeMessageSchema.safeParse({ type: 'LOOKUP_TEXT', text: '食べる', limit: 5 }).success,
    ).toBe(true);

    expect(
      RuntimeMessageSchema.safeParse({
        type: 'SAVE_VOCAB',
        item: {
          headword: '食べる',
          reading: 'たべる',
          meaningsVi: ['ăn'],
          meaningsEn: ['to eat'],
        },
      }).success,
    ).toBe(true);
  });

  it('rejects oversized text, unknown message types, extra fields, and invalid URLs', () => {
    expect(
      RuntimeMessageSchema.safeParse({ type: 'LOOKUP_TEXT', text: 'あ'.repeat(501) }).success,
    ).toBe(false);

    expect(
      RuntimeMessageSchema.safeParse({ type: 'FETCH_ARBITRARY_URL', url: 'https://evil.example' })
        .success,
    ).toBe(false);

    expect(
      RuntimeMessageSchema.safeParse({ type: 'PING', extra: 'injected' }).success,
    ).toBe(false);

    expect(isSafeHttpUrl('https://yakou.local/read')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:5173')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
  });

  it('marks manga overlay RPCs as trusted-only and rejects invalid or origin-only payloads', () => {
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('PUSH_MANGA_OVERLAY_TO_TAB')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('CLEAR_MANGA_OVERLAY')).toBe(true);

    expect(
      RuntimeMessageSchema.safeParse({
        type: 'PUSH_MANGA_OVERLAY_TO_TAB',
        tabId: 12,
        expectedOrigin: 'https://example.com',
        expectedUrl: 'https://example.com/manga/ch1',
        expectedDocumentId: 'doc_12345678',
        captureGeometry: {
          documentId: 'doc_12345678',
          captureId: 'cap_12345678',
          captureUrl: 'https://example.com/manga/ch1',
          scrollX: 0,
          scrollY: 120,
          viewportWidth: 1280,
          viewportHeight: 800,
          devicePixelRatio: 1,
          visualZoom: 1,
        },
        mode: 'bilingual',
        items: [
          {
            regionId: 'r1',
            x: 10,
            y: 20,
            width: 100,
            height: 80,
            japanese: '静かな夜',
            translationVi: 'Đêm yên tĩnh',
            translationEn: 'Quiet night',
          },
        ],
      }).success,
    ).toBe(true);

    // Reject origin-only push lacking expectedUrl/expectedDocumentId/captureGeometry
    expect(
      RuntimeMessageSchema.safeParse({
        type: 'PUSH_MANGA_OVERLAY_TO_TAB',
        tabId: 12,
        expectedOrigin: 'https://example.com',
        mode: 'bilingual',
        items: [
          {
            regionId: 'r1',
            x: 10,
            y: 20,
            width: 100,
            height: 80,
            japanese: '静かな夜',
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      RuntimeMessageSchema.safeParse({
        type: 'PUSH_MANGA_OVERLAY_TO_TAB',
        tabId: 12,
        expectedOrigin: 'https://example.com',
        expectedUrl: 'https://example.com/manga/ch1',
        expectedDocumentId: 'doc_12345678',
        captureGeometry: {
          documentId: 'doc_12345678',
          captureId: 'cap_12345678',
          captureUrl: 'https://example.com/manga/ch1',
          scrollX: 0,
          scrollY: 0,
          viewportWidth: 1280,
          viewportHeight: 800,
          devicePixelRatio: 1,
          visualZoom: 1,
        },
        mode: 'bilingual',
        items: [],
      }).success,
    ).toBe(false);
  });
});
