import { describe, expect, it } from 'vitest';
import { isSafeHttpUrl, RuntimeMessageSchema } from '@yakou/shared-types';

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
});
