import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { regionalCustomsOfficeName } from '../customs-regional-offices';
import { customsInspectionPlace } from '../customs-inspection-place';
import { boxBPayment, formatPaymentCode, graph31Lines, graph31Parts, preferenceParts, paymentBaseUnit, printablePaymentRate, stripFractionalZeros, fixedCode, procedureParts, printAmount, compareDocumentCode, type BoxBPayment } from '../customs-print-fields';

type Row = Record<string, unknown>;
export type PrintBoxes = Record<string, string[]>;
export type Payment = readonly [code: string, base: string, rate: string, sum: string, method: string];
export type PrintedDocument = readonly [code:string, number:string, date:string, end:string];
export interface PrintedGood { number: string; boxes: PrintBoxes; columns: PrintBoxes; payments: Payment[]; documents:PrintedDocument[]; graph31:ReturnType<typeof graph31Parts> }
export interface Supplement { box: string; item?: string; lines: string[]; documentRows?:PrintedDocument[] }
export type PrintParty = { top:string; lines:string[]; bottom:string };
export interface DeclarationPrintData {
  mrn: string; header: PrintBoxes; columns: PrintBoxes; goods: PrintedGood[]; supplements: Supplement[]
  transport: Record<'18'|'21', TransportPrint>
  paymentSummary: BoxBPayment[]
  commonDocuments?: PrintedDocument[]
  parties: Record<string,PrintParty[]>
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
/** Display-only: no rounding, Number conversion or change to identifier fields. */
export const shortDecimal=stripFractionalZeros;
const values = (r: Row | undefined, keys: string[], separator='  ') => join(keys.map(k => value(r,k)), separator);
function set(boxes: PrintBoxes, box: string, text: string | string[]) {
  const rows = [text].flat().filter(Boolean);
  if (rows.length) boxes[box] = rows;
}

const HEADER: Record<string, string[]> = {
  '1':['ccd_01_01','ccd_01_02','ccd_01_03'], '3':['ccd_03_01','ccd_03_02'], '4':['ccd_04_02'],
  '5':['ccd_05_01'], '6':['ccd_06_01'], '11':['ccd_11_01'],
  '15а':['ccd_15_01'], '17а':['ccd_17_01'], '19':['ccd_19_01'],
  '23':['ccd_23_01'], '24':['ccd_24_01','ccd_24_02'],
  '25':['ccd_25_01'], '26':['ccd_26_01'], '27':['ccd_27_01'],
  '48':['ccd_48_01'], '49':['ccd_49_01'], '51':['ccd_51_01','ccd_51_03'],
  '53':['ccd_53_01'],
};
const ITEM: Record<string,string[]> = {
  '32':['ccd_32_01'], '33':['ccd_33_01','ccd_33_02','ccd_33_03'], '34':['ccd_34_01'], '35':['ccd_35_01'],
  '36':['ccd_36_02','ccd_36_03','ccd_36_04'], '37':['ccd_37_01','ccd_37_02','ccd_37_03','ccd_37_04'],
  '38':['ccd_38_01'], '39':['ccd_39_01'], '41':['ccd_41_01','ccd_31_04'], '42':['ccd_42_01'],
  '43':['ccd_43_01'], '45':['ccd_45_01'], '46':['ccd_46_01'],
};
function projectParty(r: Row, box:string, brokerRecords:Row[]): PrintParty {
  const country=value(r,'ccd_cl_cnt').toUpperCase(), code=value(r,'ccd_cl_code');
  const uori=value(r,'ccd_cl_uori');
  const foreignUnregistered=/^[A-Z]{2}$/.test(country)&&country!=='UA'&&(!code||/^0+$/.test(code))&&!uori;
  const resolvedCode=code|| (foreignUnregistered?'0000000000':'');
  const number=resolvedCode&&resolvedCode.padStart(10,'0');
  const pos=value(r,'ccd_cl_pos');
  const licences=box==='14'?brokerRecords
    .filter(l=>value(l,'ccd_lic_pos')===pos || (brokerRecords.length===1&&!value(l,'ccd_lic_pos')))
    .map(l=> {
      const number=value(l,'ccd_lic_num'), date=value(l,'ccd_lic_date');
      return number?join([number,date?`від ${dateOnForm(date,true)}`:''],' '):'';
    }).filter(Boolean):[];
  return {
    top:/^[A-Z]{2}$/.test(country)&&number?country+'/'+number:'',
    lines:[value(r,'ccd_cl_name'),box==='14'?'':value(r,'ccd_cl_adr'),...new Set(licences)].filter(Boolean),
    bottom:uori||(foreignUnregistered?'000/0000/000000':''),
  };
}
const dateOnForm = (raw:string, fullYear=false) => {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(raw);
  return match && Number(match[2])>=1 && Number(match[2])<=12 && Number(match[3])>=1 && Number(match[3])<=31
    ? `${match[3]}.${match[2]}.${fullYear?match[1]:match[1].slice(2)}` : raw;
};
const countryNames = new Intl.DisplayNames(['uk'],{ type:'region', fallback:'none' });
const countryName = (code:string) => /^[A-Z]{2}$/.test(code) && code!=='ZZ' ? countryNames.of(code) ?? '' : '';
const docColumns = (r: Row, common=false):PrintedDocument => [
  value(r,'ccd_doc_code') && value(r,'ccd_doc_code').replace(/\*?$/,common?'*':'$&'), pick(r,'ccd_doc_nom','ccd_doc_name'),
  dateOnForm(pick(r,'ccd_doc_dat','ccd_doc_date_beg')), dateOnForm(value(r,'ccd_doc_date_end')),
];
const prevLine = (r: Row) => join([
  value(r,'ccd_doc_code'), join([pick(r,'ccd_doc_nom','ccd_doc_name'),dateOnForm(value(r,'ccd_doc_date_beg'))],' '),
  value(r,'ccd_doc_goods'),
], ' / ');

export type TransportRow = readonly [name:string,country:string];
type TransportPrint = { columns: string[][]; sourceLines: string[]; rows:TransportRow[]; slash:boolean };
export function transportColumns(rows:readonly TransportRow[],slash:boolean):string[][] {
  if(!slash) return [rows.map(row=>row[0]),rows.map(row=>row[1])];
  const names=rows.map(row=>row[0]).filter(Boolean), countries=[...new Set(rows.map(row=>row[1]).filter(Boolean))];
  return [names.length?[names.join('/')]:[],countries.length?[countries.join('/')]:[]];
}
function projectTransport(rows:Row[],mode:string):TransportPrint {
  const source = rows.map(r=>[value(r,'ccd_trn_name'),value(r,'ccd_trn_cnt')] as const)
    .filter(row=>row.some(Boolean));
  const plate = /^(?=[\p{L}\p{N}-]{3,26}$)(?=.*\p{N})[\p{L}\p{N}-]+$/u;
  const road = /^3\d?$/.test(mode);
  const separate = !road && (Boolean(mode) || !source.every(([name]) => Boolean(name) && plate.test(name)));
  const sourceLines = source.map(([name,country])=>join([name,country]));
  const normalizePlate = (name:string) => {
    const parts=name.split(/\s+/u);
    // A combined row with two plate-like tokens, or with a slash already supplied.
    if (parts.length>1 && parts.every(p=>plate.test(p)&&/\p{L}/u.test(p))) return parts.join('/');
    return name.replace(/[ \t]*\/[ \t]*/g,'/');
  };
  const displays:TransportRow[]=separate?source:source.map(([name,country])=>[normalizePlate(name),country]);
  return {columns:transportColumns(displays,!separate),sourceLines,rows:displays,slash:!separate};
}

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
    const reference=value(c,'ccd_07_04').replace(/^Вн\.?\s*№\s*/iu,'');
    if(reference) set(header,'7','Вн. № '+reference);
    set(header,'12',printAmount(value(c,'ccd_12_01')));
    columns['24'][0]=fixedCode(columns['24'][0],3);
    set(header,'24',join(columns['24']));
    columns['20']=[value(c,'ccd_20_01'),values(c,['ccd_20_cnt','ccd_20_02'],' '),value(c,'ccd_20_03')];
    set(header,'20',join(columns['20']));
    columns['22']=[value(c,'ccd_22_01'),printAmount(value(c,'ccd_22_02'))];
    set(header,'22',join(columns['22']));
    const borderCode=value(c,'ccd_29_01');
    if(borderCode) set(header,'29',[borderCode,regionalCustomsOfficeName(borderCode)]);
    set(header,'30',customsInspectionPlace(value(c,'ccd_30_01'),value(c,'ccd_cust_dest')));
    set(header,'15',countryName(value(c,'ccd_15_01')));
    set(header,'17',countryName(value(c,'ccd_17_01')));
    const clients = list(c.ccd_clients ?? c.ccd_client);
    const parties:DeclarationPrintData['parties']={};
    const brokerRecords=list(c.ccd_licences??c.ccd_licence).filter(row=>value(row,'ccd_lic_gr')==='14');
    for (const box of ['2','8','9','14','50']) {
      parties[box]=clients.filter(r=>value(r,'ccd_cl_gr')===box)
        .sort((a,b)=>Number(value(a,'ccd_cl_pos')||'0')-Number(value(b,'ccd_cl_pos')||'0'))
        .map(r=>projectParty(r,box,brokerRecords));
      set(header,box,parties[box].flatMap(p=>[p.top,...p.lines,p.bottom]));
    }
    // ccd_int_obl subject 5 is the driver's record in the audited export.
    const drivers=list(c.ccd_int_obl).filter(row=>value(row,'ccd_obl_subj')==='5').map(row=>{
      const person=values(row,['ccd_obl_surname','ccd_obl_name','ccd_obl_patr'],' ');
      const passport=values(row,['ccd_obl_pas_ser','ccd_obl_pas_num'],' ');
      return join([person,passport?join(['Паспорт',value(row,'ccd_obl_cnt'),'№',passport],' '):''],' ');
    }).filter(Boolean);
    const principalClients=clients.filter(row=>value(row,'ccd_cl_gr')==='50')
      .sort((a,b)=>Number(value(a,'ccd_cl_pos')||'0')-Number(value(b,'ccd_cl_pos')||'0'));
    const oldPrimary=parties['50'][0];
    const phones=[...new Set(principalClients.map(row=>value(row,'ccd_cl_tel')).filter(Boolean))];
    if(oldPrimary||drivers.length||phones.length) {
      columns['50-id']=[oldPrimary?.top??''].filter(Boolean);
      columns['50-body']=[
        ...parties['50'].flatMap((p,i)=>[i?p.top:'',...p.lines,p.bottom].filter(Boolean)),
        ...phones,...drivers,
      ];
      set(header,'50',[...columns['50-id'],...columns['50-body']]);
    }
    columns['52']=[printAmount(value(c,'ccd_51_02')),value(c,'ccd_52_02')];
    set(header,'52',join(columns['52']));
    set(columns,'delivery-deadline',dateOnForm(value(c,'ccd_52_01'),true));
    const transports = list(c.ccd_transport);
    const byBox=(box:string)=>transports.filter(t=>value(t,'ccd_trn_gr')===box);
    const transport={
      '18':projectTransport(byBox('18'),value(c,'ccd_26_01')),
      '21':projectTransport(byBox('21'),value(c,'ccd_25_01')),
    };
    set(header,'28',list(c.ccd_banks ?? c.ccd_bank).filter(r=>value(r,'ccd_bn_gr')==='28').flatMap(r=>[
      pick(r,'ccd_bn_code','ccd_bnk_code') ? 'ЄДРПОУ: '+fixedCode(pick(r,'ccd_bn_code','ccd_bnk_code'),8) : '',
      pick(r,'ccd_bn_name','ccd_bnk_name'),
      pick(r,'ccd_bn_mfo','ccd_bnk_mfo') ? 'МФО: '+pick(r,'ccd_bn_mfo','ccd_bnk_mfo') : '',
    ]));
    const paymentSummary=list(c.ccd_payments??c.ccd_payment).map(boxBPayment).filter(r=>r.some(Boolean));
    set(header,'B',paymentSummary.map(r=>join([...r])));
    const declarantAddresses=[...new Set(clients.filter(r=>value(r,'ccd_cl_gr')==='14').map(r=>value(r,'ccd_cl_adr')).filter(Boolean))];
    const place=value(c,'ccd_54_01')||(declarantAddresses.length===1?declarantAddresses[0]:'');
    set(columns,'54-date',join([place,dateOnForm(value(c,'ccd_54_03'),true)]));
    columns['54-person']=[value(c,'ccd_54_02'),values(c,['ccd_54_06','ccd_54_04'],'   '),value(c,'ccd_54_05')].filter(Boolean);
    originalBack(supplements,list(c.ccd_back));

    const commonDocs = list(c.ccd_cmn_docs ?? c.ccd_docs ?? c.ccd_doc);
    const commonDocuments = commonDocs.map(r=>docColumns(r,true)).filter(r=>r.some(Boolean));
    const firstNumber=Math.min(...rawGoods.map(g=>Number(value(g,'ccd_32_01'))));
    const goods = rawGoods.map((g): PrintedGood => {
      const number = value(g,'ccd_32_01');
      // Do not invent item numbers (used to connect boxes and supplements).
      if (!/^\d{1,4}$/.test(number) || Number(number) === 0 || unique.has(String(Number(number)))) {
        throw new Error('Missing or duplicate item number');
      }
      unique.add(String(Number(number)));
      const boxes: PrintBoxes = {}, columns: PrintBoxes = {};
      for (const [box,keys] of Object.entries(ITEM)) {
        columns[box] = keys.map(k => {
          const v=value(g,k);
          if (box==='42') return printAmount(v,4);
          if (box==='45') return printAmount(v);
          if (box==='46') return printAmount(v,5);
          return ['35','38'].includes(box)||k==='ccd_31_04' ? shortDecimal(v) : v;
        });
        set(boxes,box,join(columns[box],box==='36'?'':box==='41'?'/':'  '));
      }
      columns['36']=preferenceParts(value(c,'ccd_01_01'),value(g,'ccd_36_02'),value(g,'ccd_36_03'),value(g,'ccd_36_04'));
      set(boxes,'36',join(columns['36'],''));
      const [current,previous,feature,additional]=columns['37'];
      columns['37']=procedureParts(current,previous,feature,additional);
      set(boxes,'37',join(columns['37']));
      const hs = value(g,'ccd_33_01');
      columns['33'] = /^\d{10}$/.test(hs)
        ? [hs.slice(0,8),hs.slice(8),value(g,'ccd_33_02'),value(g,'ccd_33_03')]
        : [hs,'',value(g,'ccd_33_02'),value(g,'ccd_33_03')];
      const graph31=graph31Parts(c,g,value);
      set(boxes,'31',graph31Lines(graph31));
      set(boxes,'40',list(g.ccd_goods_prv).map(prevLine));
      const itemDocs = list(g.ccd_cmn_docs ?? g.ccd_goods_docs ?? g.ccd_goods_doc).map(r=>docColumns(r));
      // The header ccd_cmn_docs describes the declaration; ccd_doc_goods is a
      // previous-document goods reference, not a reliable destination for these rows.
      const printedCommonDocs = Number(number)===firstNumber ? commonDocuments : [];
      const docKey=([code,...rest]:PrintedDocument)=>JSON.stringify([code.replace(/\*$/,''),...rest]);
      const commonKeys=new Set(commonDocs.map(r=>docKey(docColumns(r))));
      const candidates=[...printedCommonDocs,...itemDocs.filter(row=>!commonKeys.has(docKey(row)))];
      const documents=[...new Map(candidates.filter(r=>r.some(Boolean)).map(r=>[docKey(r),r])).values()]
        .sort((a,b)=>compareDocumentCode(a[0],b[0])||a[1].localeCompare(b[1],'uk'));
      set(boxes,'44',documents.map(r=>join([...r])));
      const payments: Payment[] = list(g.ccd_goods_pay).filter(r=>!['1','true'].includes(value(r,'ccd_47_hidden').toLowerCase())).map(r=>[
        join([formatPaymentCode(value(r,'ccd_47_code')),value(r,'ccd_47_char')]),join([value(r,'ccd_47_base'),paymentBaseUnit(value(r,'ccd_47_base_type'))]),
        printablePaymentRate(value(r,'ccd_47_tax'),value(r,'ccd_47_tax_type')),
        printAmount(value(r,'ccd_47_sum')),value(r,'ccd_47_sp'),
      ]);
      originalBack(supplements,list(g.ccd_goods_back),number);
      return { number, boxes, columns, payments, documents,graph31 };
    });
    // Body order is the item number; monetary strings remain exactly as in the archive.
    goods.sort((a,b)=>Number(a.number)-Number(b.number));
    return { mrn, header, columns, goods, supplements, transport,paymentSummary,parties,commonDocuments };
  } catch {
    return null;
  }
}
