// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { projectDeclarationPdf } from './model';
import { printableLines, renderDeclarationPdf } from './render';
import { sampleMrn, sampleXml } from './fixture.testdata';

describe('Declaration PDF projection', () => {
  it('rejects summary-only and incomplete or unsafe XML', () => {
    expect(projectDeclarationPdf('{"data60_1":{}}','record')).toBeNull();
    expect(projectDeclarationPdf('<ccd/>','record')).toBeNull();
    expect(projectDeclarationPdf('<!DOCTYPE ccd [<!ENTITY a SYSTEM "file:///noaccess">]><ccd>&a;</ccd>','record')).toBeNull();
    expect(projectDeclarationPdf(sampleXml.replace('<ccd_32_01>5</ccd_32_01>','<ccd_32_01>1</ccd_32_01>'),sampleMrn)).toBeNull();
  });
  it('prints ordered items, distinct payments, exact decimals and explicit supplement values', () => {
    const m=projectDeclarationPdf(JSON.stringify({data61_1:sampleXml}),null)!;
    expect(m.mrn).toBe(sampleMrn);
    expect(m.header['2']).toContain('ТЕСТОВИЙ ВІДПРАВНИК & Ко');
    expect(m.header['8']).toContain('UA/00123456');
    expect(m.header['19']).toEqual(['0']);
    expect(m.columns['22']).toEqual(['EUR','00450.00']);
    expect(m.goods.map(g=>g.number)).toEqual(['1','2','3','4','5']);
    expect(m.goods[0].boxes['33']).toEqual(['0101000001']);
    expect(m.goods[0].columns['37']).toEqual(['4000','AA00']);
    expect(m.goods[0].boxes['31'][0]).toMatch(/КІНЕЦЬОПИСУ$/);
    expect(m.goods[0].payments).toEqual([['020','10.00','5  %','0.50','01']]);
    expect(m.header.B[0]).toContain('028');
    expect(m.supplements[0]).toMatchObject({box:'9',lines:['ТЕСТОВА ПРИМІТКА ДО ГРАФИ']});
  });
  it('wraps long unbroken identifiers without losing characters',()=>{
    expect(printableLines(['0000123456789'],4,s=>s.length).join('')).toBe('0000123456789');
  });
  it('renders all form sheets plus an overflow addendum',async()=>{
    const m=projectDeclarationPdf(sampleXml,null)!;
    const doc=await renderDeclarationPdf(m);
    const pdf=doc.toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(4);
    if(process.env.MRNODE_WRITE_SYNTHETIC_DECLARATION_PDF==='1') {
      await writeFile('/tmp/mrnode-pdf-synthetic-preview.pdf',doc,{mode:0o600});
    }
  });
});
