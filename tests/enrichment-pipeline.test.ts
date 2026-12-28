import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEnrichmentIndex,
  loadEnrichmentFile,
  parseDelimited,
} from '../scripts/dictionary/enrichment-loader.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

function makeTempFile(filename: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-enrich-'));
  tempDirs.push(dir);
  const full = path.join(dir, filename);
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

describe('Vietnamese enrichment pipeline (TSV / CSV / JSON)', () => {
  it('parses RFC 4180 CSV with quoted commas, TSV, and JSON files with multi-sense support', () => {
    const csvPath = makeTempFile(
      'sample.csv',
      [
        'headword,reading,jmdictId,senseOrdinal,meaningsVi,meaningsEn,jlptLevel,pos,reviewStatus,source,license',
        '諦める,あきらめる,1436730,1,"từ bỏ, bỏ cuộc","to give up, abandon",N3,v1,ai-generated,batch-a,CC-BY-SA-4.0',
        '下りる,おりる,1589580,1,"xuống (xe, cầu thang)","to get off",N3,v1,imported,manual-a,CC-BY-SA-4.0',
        '下りる,おりる,1589580,2,"được ban hành","to be granted",N3,v1,ai-generated,batch-a,CC-BY-SA-4.0',
        ',missing-headword,999,1,"bị loại","invalid",N5,n,imported,bad,CC-BY-SA-4.0',
      ].join('\n'),
    );

    const tsvPath = makeTempFile(
      'override.tsv',
      [
        'Expression\tReading\tdictionary\tVietnamese\tEnglish\tjlptLevel\tPOS\treviewStatus',
        '諦める\tあきらめる\t1436730:1\ttừ bỏ (đã kiểm duyệt)\tto give up\tN3\tv1\thuman-reviewed',
        '諦める\tあきらめる\t1436730:1\tbản nháp thấp hơn\tto give up\tN3\tv1\tai-generated',
      ].join('\n'),
    );

    const jsonPath = makeTempFile(
      'extra.json',
      JSON.stringify({
        items: [
          {
            headword: '夜行',
            reading: 'やこう',
            meaningsVi: ['đi đêm'],
            meaningsEn: ['night travel'],
            jlptLevel: 'N2',
            pos: ['n'],
            reviewStatus: 'imported',
            source: 'unit-json',
            license: 'CC-BY-SA-4.0',
          },
        ],
      }),
    );

    const index = createEnrichmentIndex();
    loadEnrichmentFile(index, csvPath);
    loadEnrichmentFile(index, tsvPath);
    loadEnrichmentFile(index, jsonPath);

    // Higher precedence human-reviewed wins over ai-generated; lower duplicate cannot downgrade
    const sense1 = index.getForEntrySense('1436730', 1);
    expect(sense1?.meaningsVi).toEqual(['từ bỏ (đã kiểm duyệt)']);
    expect(sense1?.reviewStatus).toBe('human-reviewed');

    // Multiple senses preserved independently
    expect(index.getForEntrySense('1589580', 1)?.meaningsVi).toContain('xuống (xe');
    expect(index.getForEntrySense('1589580', 2)?.reviewStatus).toBe('ai-generated');

    // JSON item without jmdictId indexed by expr+reading
    expect(index.getByExprReading('夜行', 'やこう')?.meaningsVi).toEqual(['đi đêm']);

    // Stats accurately account for malformed & duplicate rows
    expect(index.stats.invalidRows).toBe(1);
    expect(index.stats.duplicatesCollapsed).toBe(2);
    expect(index.stats.admittedRows).toBe(4);
  });

  it('handles escaped quotes inside CSV fields correctly', () => {
    const rows = parseDelimited('a,b\n"he said ""hi""",ok\n', ',');
    expect(rows[0]).toEqual({ a: 'he said "hi"', b: 'ok' });
  });
});
