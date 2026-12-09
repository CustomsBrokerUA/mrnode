// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { projectDeclarationPdf, shortDecimal } from './model';
import { printableLines, renderDeclarationPdf } from './render';
import { sampleMrn, sampleXml } from './fixture.testdata';
import { customsBarcode } from './barcode';
import { planBox } from './print-overflow';
import { graph31Lines, graph31Parts, printAmount, compareDocumentCode, procedureParts } from '../customs-print-fields';
import { createArchiveFormProjection } from '../archive-form-boxes';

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
    expect(m.header['8']).toContain('UA/0000123456');
    expect(m.header['19']).toEqual(['0']);
    expect(m.columns['22']).toEqual(['EUR','00450.00']);
    expect(m.goods.map(g=>g.number)).toEqual(['1','2','3','4','5']);
    expect(m.goods[0].boxes['33']).toEqual(['0101000001']);
    expect(m.goods[0].columns['37']).toEqual(['4000','AA00']);
    expect(m.goods[0].boxes['31'][0]).toMatch(/КІНЕЦЬОПИСУ$/);
    expect(m.goods[0].payments).toEqual([['020','10.00','5 %','0.50','01']]);
    expect(m.header.B[0]).toContain('028');
    expect(m.supplements[0]).toMatchObject({box:'9',lines:['ТЕСТОВА ПРИМІТКА ДО ГРАФИ']});
  });
  it('keeps party tax and customs IDs separate, and only uses graph 14 authorizations',()=>{
    const xml=sampleXml.replace('</ccd>', [
      '<ccd_clients><ccd_cl_gr>14</ccd_cl_gr><ccd_cl_pos>1</ccd_cl_pos><ccd_cl_cnt>UA</ccd_cl_cnt><ccd_cl_code>0123456789</ccd_cl_code><ccd_cl_name>ТЕСТ БРОКЕР</ccd_cl_name><ccd_cl_adr>АДРЕСА ТІЛЬКИ ДЛЯ 54</ccd_cl_adr><ccd_cl_uori>UA00123456789</ccd_cl_uori></ccd_clients>',
      '<ccd_licences><ccd_lic_gr>14</ccd_lic_gr><ccd_lic_pos>1</ccd_lic_pos><ccd_lic_num>UACBR000000001</ccd_lic_num><ccd_lic_date>20261201</ccd_lic_date></ccd_licences>',
      '<ccd_licences><ccd_lic_gr>44</ccd_lic_gr><ccd_lic_pos>1</ccd_lic_pos><ccd_lic_num>НЕ ДЛЯ 14</ccd_lic_num></ccd_licences>',
      '</ccd>',
    ].join(''));
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.parties['8'][0]).toMatchObject({top:'UA/0000123456',bottom:''});
    expect(m.parties['14'][0]).toEqual({top:'UA/0123456789',lines:['ТЕСТ БРОКЕР','UACBR000000001 від 01.12.2026'],bottom:'UA00123456789'});
    expect(m.columns['54-date']).toEqual(['Тестове місто']);
    expect(projectDeclarationPdf(xml.replace(/<ccd_54_01>[^<]*<\/ccd_54_01>/,''),null)!.columns['54-date']).toEqual(['АДРЕСА ТІЛЬКИ ДЛЯ 54']);
    expect(m.header['14'].join()).not.toContain('НЕ ДЛЯ 14');
  });
  it('keeps an archive delivery deadline out of the guarantee amount and code',()=>{
    const xml=sampleXml.replace('</ccd>','<ccd_17_01>RO</ccd_17_01><ccd_51_02>120.50</ccd_51_02><ccd_52_01>20261215</ccd_52_01><ccd_52_02>01</ccd_52_02></ccd>');
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.columns['52']).toEqual(['120.50','01']);
    expect(m.columns['delivery-deadline']).toEqual(['15.12.2026']);
    expect(m.header['17']).toEqual(['Румунія']);
    expect(projectDeclarationPdf(xml.replace('<ccd_51_02>120.50</ccd_51_02>','').replace('<ccd_52_02>01</ccd_52_02>',''),null)!.header['52']).toBeUndefined();
  });
  it('preserves exact fixed widths for business, bank and procedure codes',()=>{
    const source=sampleXml.replace('<ccd_05_01>','<ccd_24_01>11</ccd_24_01><ccd_24_02>EUR</ccd_24_02><ccd_bank><ccd_bn_gr>28</ccd_bn_gr><ccd_bn_code>9807750</ccd_bn_code></ccd_bank><ccd_05_01>')
      .replace('<ccd_37_02>00</ccd_37_02>','<ccd_37_02>0</ccd_37_02>').replace('<ccd_37_01>40</ccd_37_01>','<ccd_37_01>10</ccd_37_01>');
    const m=projectDeclarationPdf(source,null)!;
    expect(m.columns['24']).toEqual(['011','EUR']);
    expect(m.header['28']).toEqual(['ЄДРПОУ: 09807750']);
    expect(m.goods[0].columns['37']).toEqual(['1000','AA00']);
    expect(procedureParts('40','51','ZZ','3')).toEqual(['4051','ZZ03']);
    expect(procedureParts('','','','')).toEqual(['','']);
  });
  it('uses each printed monetary scale and never rounds significant figures',()=>{
    expect(['123','123.4','123.4000','0','9007199254740993.012300'].map(x=>printAmount(x))).toEqual(['123.00','123.40','123.40','0.00','9007199254740993.0123']);
    expect(printAmount('15600',4)).toBe('15600.0000');
    expect(printAmount('34.0657',5)).toBe('34.06570');
  });
  it('sorts document codes numerically across header and item rows, keeping leading zeros and stars',()=>{
    const doc=(code:string,n:string)=>'<ccd_cmn_docs><ccd_doc_code>'+code+'</ccd_doc_code><ccd_doc_nom>'+n+'</ccd_doc_nom></ccd_cmn_docs>';
    const xml=sampleXml.replace('<ccd_05_01>',doc('4103','Доп.12')+doc('1001','N')+doc('0862','N')+doc('4103','Доп.10')+doc('0730','N')+'<ccd_05_01>');
    const rows=projectDeclarationPdf(xml,null)!.goods[0].documents;
    expect(rows.map(r=>r[0])).toEqual(['0380','0730*','0862*','1001*','4103*','4103*']);
    expect(rows.slice(-2).map(r=>r[1])).toEqual(['Доп.10','Доп.12']);
    expect(['1001','0099*','28','0180'].sort(compareDocumentCode)).toEqual(['28','0099*','0180','1001']);
  });
  it('uses the archived principal phone and driver by subject in graph 50',()=>{
    const src=sampleXml.replace('<ccd_05_01>','<ccd_clients><ccd_cl_gr>50</ccd_cl_gr><ccd_cl_cnt>UA</ccd_cl_cnt><ccd_cl_code>00002222</ccd_cl_code><ccd_cl_name>ТЕСТ ПЕРЕВІЗНИК</ccd_cl_name><ccd_cl_uori>UA10000002222</ccd_cl_uori><ccd_cl_tel>+380000000000</ccd_cl_tel></ccd_clients><ccd_int_obl><ccd_obl_subj>5</ccd_obl_subj><ccd_obl_cnt>UA</ccd_obl_cnt><ccd_obl_surname>Тестовий</ccd_obl_surname><ccd_obl_name>Водій</ccd_obl_name><ccd_obl_pas_num>TEST000</ccd_obl_pas_num></ccd_int_obl><ccd_int_obl><ccd_obl_subj>2</ccd_obl_subj><ccd_obl_pas_num>OTHER</ccd_obl_pas_num></ccd_int_obl><ccd_05_01>');
    const m=projectDeclarationPdf(src,null)!;
    expect(m.columns['50-id']).toEqual(['UA/0000002222']);
    expect(m.columns['50-body']).toEqual(['ТЕСТ ПЕРЕВІЗНИК','UA10000002222','+380000000000','Тестовий Водій Паспорт UA № TEST000']);
  });
  it('recovers paragraph breaks from glued graph 31 metadata without modifying characters',()=>{
    const raw='Обладнання:- Деталь А;- Деталь Б;Торговельна марка ТестВиробник ТОВ ТестКраїна виробництва UA';
    const result=graph31Parts({}, {ccd_31_01:raw}).description;
    expect(result).toContain(':\n- Деталь А;\n- Деталь Б;\nТорговельна марка Тест\nВиробник ТОВ Тест\nКраїна виробництва');
    expect(result.replace(/\s+/gu,'')).toBe(raw.replace(/\s+/gu,''));
  });
  it('wraps long unbroken identifiers without losing characters',()=>{
    expect(printableLines(['0000123456789'],4,s=>s.length).join('')).toBe('0000123456789');
  });
  it('puts road plates and countries in transport boxes without touching the exchange rate',()=>{
    const t=(box:number,name:string,country:string)=>`<ccd_transport><ccd_trn_gr>${box}</ccd_trn_gr><ccd_trn_name>${name}</ccd_trn_name><ccd_trn_cnt>${country}</ccd_trn_cnt></ccd_transport>`;
    const xml=sampleXml.replace('<ccd_05_01>', `<ccd_25_01>30</ccd_25_01><ccd_26_01>30</ccd_26_01><ccd_23_01>51.00000000</ccd_23_01>${t(18,'AA1111BB','PL')}${t(21,'AB1234CD / XA5678BB','UA')}<ccd_05_01>`);
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.transport['18']).toMatchObject({columns:[['AA1111BB/AA0000AA'],['PL/UA']],sourceLines:['AA1111BB  PL','AA0000AA  UA']});
    expect(m.transport['21'].columns).toEqual([['AB1234CD/XA5678BB'],['UA']]);
    expect(m.header['23']).toEqual(['51.00000000']);
    expect(m.header['7']).toEqual(['Вн. № ТЕСТ-001']);
    const sea=projectDeclarationPdf(xml.replace('<ccd_25_01>30','<ccd_25_01>10').replace('AB1234CD / XA5678BB','SEA TEST NAME'),null)!;
    expect(sea.transport['21'].columns).toEqual([['SEA TEST NAME'],['UA']]);
  });
  it('encodes only valid declaration identifiers, using Code 128 B start and stop',()=>{
    const runs=customsBarcode(sampleMrn)!;
    expect(runs.slice(0,6)).toEqual([2,1,1,2,1,4]);
    expect(runs.slice(-7)).toEqual([2,3,3,1,1,1,2]);
    expect(runs.reduce((a,b)=>a+b)).toBe(233);
    expect(customsBarcode('archive-key')).toBeNull();
  });
  it('continues prose and document registers without repeating anything already on the form',()=>{
    const size=(s:string)=>s.length;
    expect(planBox(['абв где жзи клм'],5,3,size)).toEqual({visible:['абв г','де жз','и клм'],remainder:[]});
    expect(planBox(['абв где жзи клм'],5,2,size)).toEqual({visible:['абв г'],remainder:['де жзи клм']});
    expect(printableLines(['ЇжакЄхидна'],4,size)).toEqual(['Їжак','Єхид','на']);
    expect(printableLines(['і\u0308АБ'],2,size)).toEqual(['і\u0308','АБ']);
    expect(planBox(['ПОЗ-1','ПОЗ-2','ДОК З ДАНИМИ','ПОЗ-4'],7,4,size,true))
      .toEqual({visible:['ПОЗ-1','ПОЗ-2'],remainder:['ДОК З ДАНИМИ','ПОЗ-4']});
    expect(planBox(['LONG-CODE'],5,3,size,true)).toEqual({visible:[],remainder:['LONG-CODE']});
    expect(planBox(['12345','67890'],5,2,size)).toEqual({visible:['12345','67890'],remainder:[]});
  });
  it('only removes trailing fractional zeros and preserves codes, significant digits and exact 0',()=>{
    expect(['0.000','2.500','270.012000','9007199254740993.04000','0006','0800000010','1,2500','1.000e4'].map(shortDecimal))
      .toEqual(['0','2.5','270.012','9007199254740993.04','0006','0800000010','1,25','1.000e4']);
    const xml=sampleXml.replace('<ccd_38_01>2.500</ccd_38_01>','<ccd_38_01>2.500</ccd_38_01><ccd_41_01>796</ccd_41_01><ccd_31_04>42.0000</ccd_31_04><ccd_42_01>50.1200</ccd_42_01>');
    expect(projectDeclarationPdf(xml,null)!.goods[0].boxes).toMatchObject({'35':['0'],'38':['2.5'],'41':['796/42'],'42':['50.1200']});
  });
  it('marks shared graph 44 documents only on the main item, even if archive goods order is irregular',()=>{
    const shared='<ccd_cmn_docs><ccd_doc_code>0380</ccd_doc_code><ccd_doc_nom>TEST-SHARED</ccd_doc_nom></ccd_cmn_docs>';
    const goodsShared=shared.replaceAll('ccd_cmn_docs','ccd_goods_docs');
    const xml=sampleXml.replace('<ccd_goods>',shared+'<ccd_goods>'+goodsShared)
      .replace('<ccd_32_01>1</ccd_32_01>','<ccd_32_01>8</ccd_32_01>');
    const items=projectDeclarationPdf(xml,null)!.goods;
    expect(items[0].boxes['44']).toContain('0380*  TEST-SHARED');
    expect(items.at(-1)?.boxes['44'].join()).not.toContain('TEST-SHARED');
  });
  it('keeps the header subdivisions and dates tied to their source fields',()=>{
    const head='<ccd_11_01>PL</ccd_11_01><ccd_12_01>123.4500</ccd_12_01><ccd_29_01>UA408050</ccd_29_01><ccd_20_01>FCA</ccd_20_01><ccd_20_cnt>PL</ccd_20_cnt><ccd_20_02>ТЕСТ</ccd_20_02><ccd_bank><ccd_bn_gr>28</ccd_bn_gr><ccd_bn_code>00112233</ccd_bn_code><ccd_bn_name>ТЕСТ БАНК</ccd_bn_name><ccd_bn_mfo>012345</ccd_bn_mfo></ccd_bank>';
    const xml=sampleXml.replace('<ccd_05_01>',head+'<ccd_05_01>');
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.columns['20']).toEqual(['FCA','PL ТЕСТ','']);
    expect(m.header['12']).toEqual(['123.45']);
    expect(m.header['28']).toEqual(['ЄДРПОУ: 00112233','ТЕСТ БАНК','МФО: 012345']);
    expect(m.header['29'][1]).toContain('Чернівецька митниця');
    expect(projectDeclarationPdf(xml.replace('UA408050','UA999999'),null)!.header['29']).toEqual(['UA999999']);
    expect(m.goods[0].documents[0]).toEqual(['0380','TEST-INVOICE-1','07.12.26','']);
  });
  it('pads payment codes and uses the exact separate import VAT-credit identifier only for 028',()=>{
    const vat='<ccd_payer>00112233</ccd_payer><ccd_vat_cred_code>00445566</ccd_vat_cred_code>';
    const xml=sampleXml.replace('<ccd_pay_code>028</ccd_pay_code>','<ccd_pay_code>28</ccd_pay_code>'+vat)
      .replace('<ccd_47_code>020</ccd_47_code>','<ccd_47_code>20</ccd_47_code>')
      .replace('<ccd_47_tax>5</ccd_47_tax>','<ccd_47_tax>5.03000</ccd_47_tax>');
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.paymentSummary[0]).toEqual(['028','640.55','00112233','[00445566]','']);
    expect(m.goods[0].payments[0]).toEqual(['020','10.00','5.03 %','0.50','01']);
    expect(projectDeclarationPdf(xml.replace('<ccd_pay_code>28</ccd_pay_code>','<ccd_pay_code>20</ccd_pay_code>'),null)!.paymentSummary[0][3]).toBe('');
    expect(projectDeclarationPdf(xml.replace(vat,'<ccd_payer>00112233</ccd_payer>'),null)!.paymentSummary[0][3]).toBe('');
  });
  it('omits currency from graph 47 base without dropping units or changing the underlying amount',()=>{
    const candidate=(unit:string)=>sampleXml.replace('<ccd_47_base>10.00</ccd_47_base>',
      '<ccd_47_base>0010.00</ccd_47_base><ccd_47_base_type>'+unit+'</ccd_47_base_type>');
    for(const currency of ['UAH','USD','eur','грн.','€']) {
      expect(projectDeclarationPdf(candidate(currency),null)!.goods[0].payments[0]).toEqual(['020','0010.00','5 %','0.50','01']);
    }
    for(const unit of ['кг','KGM','шт.','796']) {
      expect(projectDeclarationPdf(candidate(unit),null)!.goods[0].payments[0][1]).toBe('0010.00  '+unit);
    }
  });
  it('puts import preferences in three triplets and refers to invoices only for an applicable item',()=>{
    const g='<ccd_36_02>10</ccd_36_02><ccd_36_03>0</ccd_36_03><ccd_36_04>207</ccd_36_04><ccd_inv_pos><ccd_inv_pos>1</ccd_inv_pos><ccd_inv_name>Тестова позиція</ccd_inv_name></ccd_inv_pos>';
    const xml=sampleXml.replace('<ccd_32_01>1</ccd_32_01>',g+'<ccd_32_01>1</ccd_32_01>');
    const m=projectDeclarationPdf(xml,null)!;
    expect(m.goods[0].columns['36']).toEqual(['010','000','207']);
    expect(m.goods[0].boxes['36']).toEqual(['010000207']);
    expect(m.goods[0].graph31.notice).toContain('електронний інвойс');
    expect(m.goods[1].graph31.notice).toBe('');
    expect(projectDeclarationPdf(xml.replace('0101000001','0101'),null)!.goods[0].graph31.notice).toBe('');
    expect(projectDeclarationPdf(xml.replace('ІМ','ЕК'),null)!.goods[0].columns['36']).toEqual(['010']);
  });
  it('keeps the archived invoice link at the end of point 1, then prints package places and containers',()=>{
    const invoice='Див. "електронний інвойс"';
    const example={ccd_31_01:'1. ТЕСТОВИЙ ТОВАР\n'+invoice,ccd_31_03:'2',ccd_31_03p:'0',
      ccd_goods_pack:{ccd_pk_code:'4D',ccd_pk_qty:'2.000'}};
    const head={ccd_06_01:'2',ccd_19_01:'0'};
    expect(graph31Lines(graph31Parts(head,example))).toEqual(['1. ТЕСТОВИЙ ТОВАР',invoice,'2. Місць - 2 4D/2','3. 0']);
    expect(graph31Lines(graph31Parts(head,{...example,ccd_31_03p:'1'}))[2]).toBe('2. Частина місця 4D');
    expect(graph31Lines(graph31Parts({},example))).toEqual(['1. ТЕСТОВИЙ ТОВАР',invoice]);
    expect(graph31Parts({ccd_06_01:'0'},{ccd_31_01:'ТЕСТ'}).numberedRows).toEqual(['2. Місць 0']);
    const containers=[{ccd_cnt_name:'TEST0000001',ccd_cnt_type:'22G1',ccd_cnt_ispart:'1'},
      {ccd_cnt_name:'TEST0000002',ccd_cnt_type:'45G1',ccd_cnt_ispart:'2'}];
    expect(graph31Parts({...head,ccd_19_01:'1'},{...example,ccd_goods_cont:containers,ccd_31_02:'2'}).numberedRows[1])
      .toBe('3. 2/TEST0000001/22G1/1 TEST0000002/45G1/2');
  });
  it('preserves Customs numbering verbatim without inventing point 1 on either surface',()=>{
    for (const description of ['1.ТЕСТОВИЙ ТОВАР', '1. ТЕСТОВИЙ ТОВАР', 'ТЕСТОВИЙ ТОВАР']) {
      const xml=sampleXml.replace(/<ccd_31_01>[^<]*<\/ccd_31_01>/u,'<ccd_31_01>'+description+'</ccd_31_01>');
      const m=projectDeclarationPdf(xml,null)!;
      expect(m.goods[0].boxes['31'][0]).toBe(description);
      expect(createArchiveFormProjection(xml)?.(0)?.['31']?.[0]).toBe(description);
    }
    const invoice='Див. "електронний інвойс"';
    expect(graph31Lines(graph31Parts({}, {ccd_31_01:invoice}))).toEqual([invoice]);
    expect(graph31Lines(graph31Parts({}, {ccd_31_01:'1. '+invoice}))).toEqual(['1.',invoice]);
  });
  it('uses the same order in the archive viewer and PDF projection (including long descriptions)',async()=>{
    const xml=sampleXml.replace('<ccd_05_01>','<ccd_06_01>2</ccd_06_01><ccd_05_01>')
      .replace('<ccd_32_01>1</ccd_32_01>','<ccd_32_01>1</ccd_32_01><ccd_31_03>2</ccd_31_03><ccd_goods_pack><ccd_pk_code>4D</ccd_pk_code><ccd_pk_qty>2</ccd_pk_qty></ccd_goods_pack><ccd_inv_pos><ccd_inv_name>Тест</ccd_inv_name></ccd_inv_pos>');
    const m=projectDeclarationPdf(xml,null)!;
    expect(createArchiveFormProjection(xml)?.(0)?.['31']).toEqual(m.goods[0].boxes['31']);
    expect(m.goods[0].boxes['31'].slice(1)).toEqual(['Див. "електронний інвойс"','2. Місць - 2 4D/2','3. 0']);
    if(process.env.MRNODE_WRITE_SYNTHETIC_DECLARATION_PDF==='1') {
      await writeFile('/tmp/mrnode-graph31-check.pdf',await renderDeclarationPdf(m),{mode:0o600});
    }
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
  it('renders separate graph 47 and B rows using the embedded narrow font',async()=>{
    const m=projectDeclarationPdf(sampleXml,null)!;
    m.goods[0].payments=[
      ['020','12345.67','0 %','0.00','01'],
      ['028','12345.67','20 %','2469.13','01'],
    ];
    m.goods[1].payments=[['028','1122.33','20 %','224.47','01']];
    m.paymentSummary=[
      ['020','123.45','00001111','',''],
      ['028','4567.89','00002222','[00003333]',''],
    ];
    const pdf=await renderDeclarationPdf(m);
    expect(pdf.toString('latin1')).toContain('LiberationSansNarrow');
    if(process.env.MRNODE_WRITE_SYNTHETIC_DECLARATION_PDF==='1') {
      await writeFile('/tmp/mrnode-payment-typesetting.pdf',pdf,{mode:0o600});
    }
  });
});
