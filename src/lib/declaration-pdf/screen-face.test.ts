import { describe, expect, it } from 'vitest';
import { MAIN_GRID } from './grid';
import { projectDeclarationPdf } from './model';
import { sampleMrn, sampleXml } from './fixture.testdata';
import { composeScreenFace, withScreenCommonDocuments } from './screen-face';

describe('one-sheet interactive customs face', () => {
  const data = projectDeclarationPdf(sampleXml.replace('</ccd>',
    '<ccd_cmn_docs><ccd_doc_code>0100</ccd_doc_code><ccd_doc_nom>COMMON-ID</ccd_doc_nom></ccd_cmn_docs></ccd>'), sampleMrn)!;

  it('paints the same grid and declaration-wide totals while changing the active goods fields', () => {
    const a=composeScreenFace(data, withScreenCommonDocuments(data,data.goods[0]));
    const b=composeScreenFace(data, withScreenCommonDocuments(data,data.goods[1]));
    const grid=(x:typeof a)=>x.flatMap(m=>m.kind==='line'?[m]:[]);
    const text=(x:typeof a)=>x.flatMap(m=>m.kind==='text'?[m.content]:[]).join(' ');
    expect(grid(a)).toHaveLength(MAIN_GRID.length);
    expect(grid(a)).toEqual(grid(b));
    expect(text(a)).toContain('01010000 01');
    expect(text(b)).toContain('01010000 02');
    expect(text(b)).not.toContain('01010000 01');
    expect(text(a)).toContain('TEST-INVOICE-1');
    expect(text(b)).toContain('TEST-INVOICE-2');
    for(const sheet of [a,b]){
      expect(text(sheet)).toContain('COMMON-ID');
      expect(text(sheet)).toContain('640.55');
      expect(text(sheet)).not.toMatch(/Доповнення №|Див\. доп\./u);
      expect(sheet.some(m=>m.kind==='rect'&&m.height===22.5)).toBe(true);
    }
  });
});
