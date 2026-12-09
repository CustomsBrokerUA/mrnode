type PrintLine = { text: string; offset: number; fits: boolean };
const graphemes = new Intl.Segmenter('uk', { granularity: 'grapheme' });

/** Customs print fills a line to the last fitting glyph, including inside words. */
function* wrapForBox(row: string, width: number, measure: (s: string) => number, atomic: boolean): Generator<PrintLine> {
  let base = 0;
  for (const paragraph of row.split('\n')) {
    if (atomic || !paragraph) {
      yield { text: paragraph, offset: base, fits: measure(paragraph) <= width };
    } else {
      let line = '', offset = 0;
      for (const { segment, index } of graphemes.segment(paragraph)) {
        if (line && measure(line + segment) > width) {
          yield { text: line, offset: base + offset, fits: true };
          line = '';
        }
        if (!line) {
          offset = index;
          if (measure(segment) > width) {
            yield { text: segment, offset: base + offset, fits: false };
            continue;
          }
        }
        line += segment;
      }
      if (line) yield { text: line, offset: base + offset, fits: true };
    }
    base += paragraph.length + 1;
  }
}

export function printableLines(raw: readonly string[], width: number, measure: (s: string) => number): string[] {
  // An unusually wide glyph is still preserved in an addendum, never dropped.
  return raw.flatMap(row => Array.from(wrapForBox(row.replace(/\t/g, '  '), width, measure, false), line => line.text));
}

/** Keep document rows intact, and move only the unprinted tail of prose. */
export function planBox(
  values: readonly string[], width: number, capacity: number, measure: (s: string) => number, atomicRows = false,
): { visible: string[]; remainder: string[] } {
  const accepted: Array<PrintLine & { row: number }> = [];
  for (const [row, value] of values.entries()) {
    for (const line of wrapForBox(value, width, measure, atomicRows)) {
      if (accepted.length >= capacity || !line.fits) {
        const first = accepted.length >= capacity && accepted.length
          ? accepted.pop()! : { ...line, row };
        // If a logical row contains multiple manual lines, do not split it in an atomic field.
        let start = first.offset;
        if (atomicRows) {
          start = 0;
          while (accepted.at(-1)?.row === first.row) accepted.pop();
        }
        return { visible: accepted.map(x => x.text), remainder: [values[first.row].slice(start), ...values.slice(first.row + 1)] };
      }
      accepted.push({ ...line, row });
    }
  }
  return { visible: accepted.map(x => x.text), remainder: [] };
}
