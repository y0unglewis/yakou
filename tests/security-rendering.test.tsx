// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DictionaryResultView, VocabularyManagerView } from '@yakou/ui';
import type { LookupResponse, VocabularyItem } from '@yakou/shared-types';

describe('Untrusted text rendering safety', () => {
  it('renders HTML/script payloads strictly as inert text in dictionary results', () => {
    const xssPayload = '<img src=x onerror="window.__XSS__=1"><script>window.__XSS__=2</script>';
    const response: LookupResponse = {
      query: xssPayload,
      normalizedQuery: xssPayload,
      isSentence: false,
      status: 'ok',
      elapsedMs: 1,
      tokens: [],
      candidates: [
        {
          entry: {
            id: 'jm:xss',
            headword: '試験',
            reading: 'しけん',
            altHeadwords: [],
            altReadings: [],
            kanji: [],
            pos: ['n'],
            isCommon: false,
            sources: ['test'],
            senses: [
              {
                senseNumber: 1,
                pos: ['n'],
                meaningsEn: [xssPayload],
                meaningsVi: [xssPayload],
                viStatus: 'verified',
              },
            ],
          },
          matchType: 'exact',
          score: 100,
          matchedTerm: '試験',
          ruby: [{ text: '試験', reading: 'しけん' }],
          kanjiDetails: [],
        },
      ],
    };

    const { container } = render(<DictionaryResultView response={response} locale="vi" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getAllByText(xssPayload).length).toBe(2);
  });

  it('blocks unsafe javascript: source links in VocabularyManagerView', () => {
    const items: VocabularyItem[] = [
      {
        id: 'voc_unsafe',
        dedupeKey: '猫::ねこ',
        headword: '猫',
        reading: 'ねこ',
        meaningsVi: ['mèo'],
        viStatus: 'verified',
        meaningsEn: ['cat'],
        sinoVi: [],
        pos: ['n'],
        tags: [],
        source: {
          url: 'javascript:alert(1)',
          title: 'Malicious Link',
          capturedAt: '2026-12-28T00:00:00.000Z',
        },
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
      },
    ];

    const { container } = render(
      <VocabularyManagerView
        items={items}
        locale="vi"
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText('Malicious Link')).toBeInTheDocument();
  });
});
