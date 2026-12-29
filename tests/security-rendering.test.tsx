// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen } from '@testing-library/react';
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

  it('renders compact overlay with single missing-VI warning, inline Hán Việt, and expandable senses/Kanji', () => {
    const response: LookupResponse = {
      query: '留学',
      normalizedQuery: '留学',
      isSentence: false,
      status: 'ok',
      elapsedMs: 1,
      tokens: [],
      candidates: [
        {
          entry: {
            id: 'jm:ryugaku',
            headword: '留学',
            reading: 'りゅうがく',
            altHeadwords: [],
            altReadings: [],
            kanji: ['留', '学'],
            pos: ['n', 'vs'],
            jlptLevel: 'N4',
            isCommon: true,
            sources: ['jmdict'],
            senses: [
              {
                senseNumber: 1,
                pos: ['n', 'vs'],
                meaningsEn: ['studying abroad'],
                meaningsVi: [],
                viStatus: 'unavailable',
              },
              {
                senseNumber: 2,
                pos: ['n'],
                meaningsEn: ['academic exchange'],
                meaningsVi: [],
                viStatus: 'unavailable',
              },
            ],
          },
          matchType: 'exact',
          score: 100,
          matchedTerm: '留学',
          ruby: [{ text: '留学', reading: 'りゅうがく' }],
          kanjiDetails: [
            {
              character: '留',
              sinoVi: ['lưu'],
              onReadings: ['リュウ'],
              kunReadings: ['と.める'],
              meaningsEn: ['detain'],
              strokeCount: 10,
            },
            {
              character: '学',
              sinoVi: ['học'],
              onReadings: ['ガク'],
              kunReadings: ['まな.ぶ'],
              meaningsEn: ['study'],
              strokeCount: 8,
            },
          ],
        },
      ],
    };

    render(<DictionaryResultView response={response} locale="vi" compact />);
    // Single missing-VI notice per entry (never repeated for sense #2)
    expect(screen.getAllByTestId('vi-unavailable-once')).toHaveLength(1);
    // Inline Hán Việt summary visible in header immediately
    expect(screen.getByText(/lưu học/i)).toBeInTheDocument();
    // Secondary sense and Kanji grid are collapsed initially in compact mode
    expect(screen.queryByText('academic exchange')).toBeNull();
    expect(screen.queryByText('ON: リュウ')).toBeNull();

    // Expand secondary senses & Kanji details
    fireEvent.click(screen.getByTestId('toggle-more-senses-btn'));
    expect(screen.getByText('academic exchange')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('toggle-kanji-details-btn'));
    expect(screen.getByText('ON: リュウ')).toBeInTheDocument();
    expect(screen.getByText('ON: ガク')).toBeInTheDocument();
  });
});
