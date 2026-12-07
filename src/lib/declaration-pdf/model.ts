import { XMLParser, XMLValidator } from 'fast-xml-parser';

type Row = Record<string, unknown>;
export type PrintBoxes = Record<string, string[]>;
export type Payment = readonly [code: string, base: string, rate: string, sum: string, method: string];
export interface PrintedGood { number: string; boxes: PrintBoxes; columns: PrintBoxes; payments: Payment[] }
export interface Supplement { box: string; item?: string; lines: string[] }
export interface DeclarationPrintData {
  mrn: string; header: PrintBoxes; columns: PrintBoxes; goods: PrintedGood[]; supplements: Supplement[]
}

const parser = new XMLParser({
  parseTagValue: false, ignoreAttributes: true, removeNSPrefix: true,
  processEntities: false, trimValues: false,
});
const obj = (v: unknown): Row | undefined => !!v && typeof v === 'object' && !Array.isArray(v) ? v as Row : undefined;
const list = (v: unknown): Row[] => (Array.isArray(v) ? v : [v])
  .map((x:unknown)=>obj(x)).filter((x):x is Row=>x!==undefined);
const entities: Record<string, string> = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'" };
function value(r: Row | undefined, k: string): string {
  const v = r?.[k];
  if (typeof v !== 'string') return '';
  return v.replace(/&(#x[a-f\d]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, key: string) => {
    if (key[0] !== '#') return entities[key] ?? whole;
    const num = /^#x/i.test(key) ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return num >= 32 && num <= 0x10ffff && (num < 0xd800 || num > 0xdfff) ? String.fromCodePoint(num) :
      (num === 10 || num === 13 || num === 9 ? String.fromCodePoint(num) : whole);
  }).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
}
const pick = (r: Row | undefined, ...keys: string[]) => keys.map(k => value(r,k)).find(Boolean) ?? '';
const join = (parts: string[], separator='  ') => parts.filter(Boolean).join(separator);
const values = (r: Row | undefined, keys: string[], separator='  ') => join(keys.map(k => value(r,k)), separator);
function set(boxes: PrintBoxes, box: string, text: string | string[]) {
  const rows = [text].flat().filter(Boolean);
  if (rows.length) boxes[box] = rows;
}

const HEADER: Record<string, string[]> = {
  '1':['ccd_01_01','ccd_01_02','ccd_01_03'], '3':['ccd_03_01','ccd_03_02'], '4':['ccd_04_02'],
  '5':['ccd_05_01'], '6':['ccd_06_01'], '7':['ccd_07_04'], '11':['ccd_11_01'], '12':['ccd_12_01'],
  '15а':['ccd_15_01'], '17а':['ccd_17_01'], '19':['ccd_19_01'], '20':['ccd_20_01','ccd_20_cnt','ccd_20_02'],
  '22':['ccd_22_01','ccd_22_02'], '23':['ccd_23_01'], '24':['ccd_24_01','ccd_24_02'],
  '25':['ccd_25_01'], '26':['ccd_26_01'], '27':['ccd_27_01'], '29':['ccd_29_01'], '30':['ccd_30_01'],
  '48':['ccd_48_01'], '49':['ccd_49_01'], '51':['ccd_51_01','ccd_51_02','ccd_51_03'], '52':['ccd_52_02','ccd_52_01'],
  '53':['ccd_53_01'],
};
const ITEM: Record<string,string[]> = {
  '32':['ccd_32_01'], '33':['ccd_33_01','ccd_33_02','ccd_33_03'], '34':['ccd_34_01'], '35':['ccd_35_01'],
  '36':['ccd_36_02','ccd_36_03','ccd_36_04'], '37':['ccd_37_01','ccd_37_02','ccd_37_03','ccd_37_04'],
  '38':['ccd_38_01'], '39':['ccd_39_01'], '41':['ccd_41_01','ccd_31_04'], '42':['ccd_42_01'],
  '43':['ccd_43_01'], '45':['ccd_45_01'], '46':['ccd_46_01'],
};
function party(r: Row): string[] {
  return [value(r,'ccd_cl_name'),value(r,'ccd_cl_adr'),values(r,['ccd_cl_cnt','ccd_cl_code'],'/')].filter(Boolean);
}
const dateOnForm = (raw:string) => {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(raw);
  return match && Number(match[2])>=1 && Number(match[2])<=12 && Number(match[3])>=1 && Number(match[3])<=31
    ? `${match[3]}.${match[2]}.${match[1].slice(2)}` : raw;
};
const countryNames = new Intl.DisplayNames(['uk'],{ type:'region', fallback:'none' });
const countryName = (code:string) => /^[A-Z]{2}$/.test(code) && code!=='ZZ' ? countryNames.of(code) ?? '' : '';
const docLine = (r: Row) => join([
  value(r,'ccd_doc_code'), pick(r,'ccd_doc_nom','ccd_doc_name'),
  dateOnForm(pick(r,'ccd_doc_dat','ccd_doc_date_beg')), dateOnForm(value(r,'ccd_doc_date_end')),
]);
const prevLine = (r: Row) => join([
  value(r,'ccd_doc_code'), pick(r,'ccd_doc_nom','ccd_doc_name'),
  value(r,'ccd_doc_goods'),dateOnForm(value(r,'ccd_doc_date_beg')),
], ' / ');

function originalBack(supplements: Supplement[], entries: Row[], item?: string) {
  for (const r of entries) {
    const content = pick(r,'ccd_back_content','ccd_bk_content');
    if (content) supplements.push({ box: value(r,'ccd_bk_gr') || '—', item, lines:[content] });
  }
}

function ccdRoot(stored: string): Row | undefined {
  let xml = stored.trim();
  if (xml.length > 8_000_000) return;
  if (/^[\[{]/.test(xml)) {
    const payload = obj(JSON.parse(xml))?.data61_1;
    if (typeof payload !== 'string') return;
    xml = payload.trim();
  }
  if (xml.length > 8_000_000 || !xml.startsWith('<') || /<!DOCTYPE|<!ENTITY/i.test(xml)
    || XMLValidator.validate(xml) !== true) return;
  const data = obj(parser.parse(xml));
  return obj(data?.ccd) ?? obj(obj(data?.['UA.SFS.RSP.61.1'])?.ccd);
}

export function projectDeclarationPdf(stored: string | null, archiveMrn: string | null): DeclarationPrintData | null {
  if (!stored) return null;
  try {
    const c = ccdRoot(stored);
    if (!c) return null;
    const keyParts = ['ccd_07_01','ccd_07_02','ccd_07_03'].map(k=>value(c,k));
    const mrn = value(c,'MRN') || archiveMrn?.trim() || (keyParts.every(Boolean) ? keyParts.join('/') : '');
    const rawGoods = list(c.ccd_goods);
    // Summary/placeholder records are not printable as complete declarations.
    if (!mrn || !rawGoods.length || rawGoods.length > 500) return null;
    const unique = new Set<string>();
    const header: PrintBoxes = {}, columns: PrintBoxes = {}, supplements: Supplement[] = [];
    for (const [box,keys] of Object.entries(HEADER)) {
      columns[box] = keys.map(k=>value(c,k));
      set(header,box,values(c,keys));
    }
    set(header,'15',countryName(value(c,'ccd_15_01')));
    set(header,'17',countryName(value(c,'ccd_17_01')));
    const clients = list(c.ccd_clients ?? c.ccd_client);
    for (const box of ['2','8','9','14','50']) {
      set(header,box,clients.filter(x=>value(x,'ccd_cl_gr')===box).flatMap(party));
    }
    const transports = list(c.ccd_transport);
    for (const box of ['18','21']) {
      const lines = transports.filter(t=>value(t,'ccd_trn_gr')===box).map(r=>values(r,['ccd_trn_name','ccd_trn_cnt']));
      set(header,box,lines);
    }
    set(header,'28',list(c.ccd_banks ?? c.ccd_bank).filter(r=>value(r,'ccd_bn_gr')==='28').flatMap(r=>[
      pick(r,'ccd_bn_name','ccd_bnk_name'),
      join([pick(r,'ccd_bn_code','ccd_bnk_code'),pick(r,'ccd_bn_mfo','ccd_bnk_mfo')], '  /  '),
      pick(r,'ccd_bn_iban','ccd_bn_acnt','ccd_bnk_acc'),
    ]));
    set(header,'B',list(c.ccd_payments).map(r=>values(r,['ccd_pay_code','ccd_pay_sum','ccd_pay_cur','ccd_pay_sp','ccd_pay_bank'])));
    set(header,'54',['ccd_54_01','ccd_54_03','ccd_54_02','ccd_54_05','ccd_54_06','ccd_54_04'].map(k=>value(c,k)));
    originalBack(supplements,list(c.ccd_back));

    const commonDocs = list(c.ccd_cmn_docs ?? c.ccd_docs ?? c.ccd_doc);
    const goods = rawGoods.map((g,index): PrintedGood => {
      const number = value(g,'ccd_32_01');
      // Do not invent item numbers (used to connect boxes and supplements).
      if (!/^\d{1,4}$/.test(number) || Number(number) === 0 || unique.has(String(Number(number)))) {
        throw new Error('Missing or duplicate item number');
      }
      unique.add(String(Number(number)));
      const boxes: PrintBoxes = {}, columns: PrintBoxes = {};
      for (const [box,keys] of Object.entries(ITEM)) {
        columns[box] = keys.map(k=>value(g,k));
        set(boxes,box,values(g,keys,box==='36'?'':'  '));
      }
      // Graph 37 comprises two subfields; concatenate the original components,
      // without substituting unknown special or prior regimes.
      const proc = columns['37'];
      columns['37'] = [proc.slice(0,2).join(''),proc.slice(2).join('')];
      set(boxes,'37',join(columns['37']));
      const hs = value(g,'ccd_33_01');
      columns['33'] = /^\d{10}$/.test(hs)
        ? [hs.slice(0,8),hs.slice(8),value(g,'ccd_33_02'),value(g,'ccd_33_03')]
        : [hs,'',value(g,'ccd_33_02'),value(g,'ccd_33_03')];
      const packageRows = list(g.ccd_goods_pack).map(r=>values(r,['ccd_pk_code','ccd_pk_qty','ccd_pk_text'],' / '));
      const containers = list(g.ccd_goods_cont).map(r=>values(r,['ccd_cnt_name','ccd_cnt_type']));
      const places = value(g,'ccd_31_03');
      const containersCount = value(g,'ccd_31_02');
      set(boxes,'31',[
        value(g,'ccd_31_01'),
        ...packageRows, ...containers,
        !packageRows.length && places ? 'Місць: '+places : '',
        !containers.length && containersCount ? 'Контейнери: '+containersCount : '',
      ]);
      set(boxes,'40',list(g.ccd_goods_prv).map(prevLine));
      const itemDocs = list(g.ccd_cmn_docs ?? g.ccd_goods_docs ?? g.ccd_goods_doc).map(docLine);
      // The header ccd_cmn_docs describes the declaration; ccd_doc_goods is a
      // previous-document goods reference, not a reliable destination for these rows.
      const printedCommonDocs = index===0 ? commonDocs.map(docLine) : [];
      set(boxes,'44',[...new Set([...printedCommonDocs,...itemDocs])]);
      const payments: Payment[] = list(g.ccd_goods_pay).filter(r=>!['1','true'].includes(value(r,'ccd_47_hidden').toLowerCase())).map(r=>[
        values(r,['ccd_47_code','ccd_47_char']),values(r,['ccd_47_base','ccd_47_base_type']),
        values(r,['ccd_47_tax','ccd_47_tax_type']),value(r,'ccd_47_sum'),value(r,'ccd_47_sp'),
      ]);
      originalBack(supplements,list(g.ccd_goods_back),number);
      return { number, boxes, columns, payments };
    });
    // Body order is the item number; monetary strings remain exactly as in the archive.
    goods.sort((a,b)=>Number(a.number)-Number(b.number));
    return { mrn, header, columns, goods, supplements };
  } catch {
    return null;
  }
}
