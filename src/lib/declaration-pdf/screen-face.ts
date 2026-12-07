import { BODY, SMALL, NARROW, paintFirstSheet, type FacePen } from './face';
import type { DeclarationPrintData, PrintedGood } from './model';
import { compareDocumentCode } from '../customs-print-fields';

export const FACES = {
  [BODY]: { family: 'MRNodePaperMono', ascent: 1667 / 2048, fallback: 0.6 },
  [SMALL]: { family: 'MRNodePaperLabel', ascent: 1854 / 2048, fallback: 0.5 },
  [NARROW]: { family: 'MRNodePaperNarrow', ascent: 1916 / 2048, fallback: 0.44 },
} as const;
type Font = keyof typeof FACES;
export type MeasureFace = (text: string, size: number, family: string) => number;
type Point = readonly [number, number];
type ScreenMark =
  | { kind: 'text'; x: number; y: number; content: string; font: Font; size: number; color: string; rotate?: string }
  | { kind: 'line'; from: Point; to: Point; color: string; width: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; color: string };


/** Common documents belong to the declaration, not to the first selected product. */
export function withScreenCommonDocuments(data: DeclarationPrintData, good: PrintedGood): PrintedGood {
  if (!data.commonDocuments?.length) return good;
  const rows=[...new Map([...data.commonDocuments,...good.documents].map(row=>[JSON.stringify(row),row])).values()]
    .sort((a,b)=>compareDocumentCode(a[0],b[0])||a[1].localeCompare(b[1],'uk'));
  return {...good, documents:rows, boxes:{...good.boxes, '44':rows.map(row=>row.filter(Boolean).join('  '))}};
}

/** The SVG adapter records the same first-sheet drawing commands as PDFKit. */
export function composeScreenFace(data: DeclarationPrintData, good: PrintedGood, measure?: MeasureFace) {
  const marks: ScreenMark[] = [];
  let font: Font = BODY, size = 11.52, color = '#000000', stroke = '#808080', strokeWidth = .24;
  let from: Point = [0, 0], to: Point = [0, 0], rotate: string | undefined;
  let pending: Array<{ x: number; y: number; width: number; height: number }> = [];
  const transforms: Array<string | undefined> = [];
  const pen: FacePen = {
    font(v) { if (v === BODY || v === SMALL || v === NARROW) font = v; return pen; },
    fontSize(v) { size = v; return pen; },
    fillColor(v) { color = v; return pen; },
    text(content, x, y, opts) {
      marks.push({ kind: 'text', x, y: y + (opts.baseline === 'alphabetic' ? 0 : size * FACES[font].ascent),
        content: content === 'Див. доп.' ? '…' : content, font, size, color, rotate });
      return pen;
    },
    widthOfString(s) { return measure?.(s, size, FACES[font].family) ?? Array.from(s).length * size * FACES[font].fallback; },
    strokeColor(v) { stroke = v; return pen; },
    lineWidth(v) { strokeWidth = v; return pen; },
    moveTo(x,y) { from = [x,y]; return pen; },
    lineTo(x,y) { to = [x,y]; return pen; },
    stroke() { marks.push({ kind: 'line', from, to, color: stroke, width: strokeWidth }); return pen; },
    rect(x,y,width,height) { pending.push({ x,y,width,height }); return pen; },
    fill(v) { for (const r of pending) marks.push({ kind: 'rect', ...r, color: v }); pending = []; return pen; },
    save() { transforms.push(rotate); return pen; },
    restore() { rotate = transforms.pop(); return pen; },
    rotate(angle,{origin:[x,y]}) { rotate = `rotate(${angle} ${x} ${y})`; return pen; },
    dash() { return pen; }, // The first sheet has no dashed strokes.
  };
  // There is one on-screen form; the same face always displays the selected good.
  paintFirstSheet(pen, data, good, 1, [], true);
  return marks;
}
