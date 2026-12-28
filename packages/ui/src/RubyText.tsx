import type { RubySegment } from '@yakou/shared-types';

export interface RubyTextProps {
  segments: RubySegment[];
  showFurigana?: boolean;
  className?: string;
}

export function RubyText({ segments, showFurigana = true, className }: RubyTextProps) {
  return (
    <span className={className ? `yk-jp ${className}` : 'yk-jp'}>
      {segments.map((seg, idx) =>
        showFurigana && seg.reading ? (
          <ruby className="yk-ruby" key={`${seg.text}-${idx}`}>
            {seg.text}
            <rp>(</rp>
            <rt>{seg.reading}</rt>
            <rp>)</rp>
          </ruby>
        ) : (
          <span key={`${seg.text}-${idx}`}>{seg.text}</span>
        ),
      )}
    </span>
  );
}
