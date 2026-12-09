type Row=Record<string,unknown>;
const text=(v:unknown)=>typeof v==='string'?v.trim():'';
const arr=(v:unknown)=>Array.isArray(v)?v:v==null?[]:[v];
const obj=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);

export const invoiceNotice='Див. "електронний інвойс"';
const invoiceReference=/див\.?\s*["«„“]?\s*електронний\s+інвойс["»“”]?/iu;
export const hasInvoiceNotice=(s:string)=>invoiceReference.test(s);

export function hasPrintableInvoice(declaration:Row,good:Row):boolean {
  if(!/^\d{10}$/.test(text(good.ccd_33_01))) return false;
  const item=text(good.ccd_32_01);
  const own=arr(good.ccd_inv_pos??good.ccd_invpos??good.ccd_inv_spec);
  const shared=arr(declaration.ccd_inv_pos??declaration.ccd_invpos??declaration.ccd_inv_spec)
    .filter(x=>obj(x)&&item&&text(x.ccd_inv_g)===item);
  return [...own,...shared].some(x=>obj(x)&&Object.keys(x).some(k=>
    /^ccd_inv_(name|art|article|qty|quant|qnt|price|sum(?:_cur|cur)?|tm|trademark|prod_name|unit)$/.test(k)&&!!text(x[k])));
}

type Box31 = { description:string; notice:string; numberedRows:string[] };
const objectRows=(v:unknown)=>arr(v).filter(obj);
const integer=(s:string)=>/^\d+$/.test(s);

/** Graph 31 on the print form and in the interactive archive, based on archived 61.1 fields. */
export function graph31Parts(declaration:Row,good:Row,read:(row:Row,key:string)=>string=(row,key)=>text(row[key])):Box31 {
  const source=read(good,'ccd_31_01');
  const invoice=hasInvoiceNotice(source)||hasPrintableInvoice(declaration,good);
  // Keep the description numbering supplied by Customs; never add our own point 1.
  const description=source.replace(new RegExp(invoiceReference.source,'giu'),'').trim()
    .split(/\r\n?|\n/u).map(line=>line
      .replace(/(?<=[;:])[ \t]*(?=-[ \t]+)/gu,'\n')
      .replace(/(?<=\S)[ \t]*(?=(?:Торговельна\s+марка|Виробник|Країна\s+виробництва)\s)/gu,'\n')).join('\n');
  const notice=invoice?invoiceNotice:'';
  const numberedRows:string[]=[];
  const totalPackages=read(declaration,'ccd_06_01');
  if (totalPackages) {
    const count=read(good,'ccd_31_03')||(/^0+$/.test(totalPackages)?'0':'');
    const kind=read(good,'ccd_31_03p');
    const packing=objectRows(good.ccd_goods_pack);
    // ccd_31_03 counts places for this item. Package rows carry the codes
    // and their own quantities; a shared place is not an extra package.
    const packageDetails=packing.map(r=>{
      const code=read(r,'ccd_pk_code'), quantity=stripFractionalZeros(read(r,'ccd_pk_qty')), label=read(r,'ccd_pk_text');
      const pair=code && quantity && kind!=='1' ? code+'/'+quantity : code || (kind!=='1'?quantity:'');
      return [pair,label].filter(Boolean).join(' ');
    }).filter(Boolean);
    const placesLabel=kind==='1'?'Частина місця':kind==='3'?'Упаковка (тара) за окремою МД':integer(count)?(Number(count)===0?'Місць 0':'Місць - '+count):'';
    const places=[placesLabel,...packageDetails].filter(Boolean);
    if(places.length) numberedRows.push('2. '+places.join(' '));
  }
  const containerFlag=read(declaration,'ccd_19_01');
  if(containerFlag==='0') numberedRows.push('3. 0');
  else if(containerFlag==='1'){
    const rows=objectRows(good.ccd_goods_cont).map(r=>[
      read(r,'ccd_cnt_name'),read(r,'ccd_cnt_type'),read(r,'ccd_cnt_ispart'),
    ]).filter(([number])=>number);
    const count=read(good,'ccd_31_02');
    const total=integer(count)&&Number(count)>0?count:rows.length?String(new Set(rows.map(r=>r[0])).size):'';
    if(total) {
      const details=rows.map(r=>r.join('/').replace(/\/+$/g,'')).join(' ');
      numberedRows.push('3. '+total+(details?'/'+details:''));
    }
  }
  return {description,notice,numberedRows};
}

export function graph31Lines(box:Box31):string[]{
  return [box.description,box.notice,...box.numberedRows].filter(Boolean);
}

const triplet=(value:string)=>/^\d{1,3}$/.test(value)?value.padStart(3,'0'):value;

export function preferenceParts(direction:string,duty:string,excise:string,vat:string):string[] {
  const importDirection=/^[ІIИ][МM]$/iu.test(direction);
  const exportDirection=/^[ЕE][КK]$/iu.test(direction);
  if(exportDirection) return duty?[triplet(duty)]:[];
  const source=[duty,excise,vat];
  if(importDirection) return source.map(v=>triplet(v||'0'));
  return source.map(triplet);
}

export function formatPaymentCode(code:string):string {
  return /^\d{1,3}$/.test(code)?code.padStart(3,'0'):code;
}

export function stripFractionalZeros(value:string):string {
  return /^[-+]?\d+[.,]\d+$/.test(value)?value.replace(/0+$/,'').replace(/[.,]$/,''):value;
}

/** Align a numeric code to its declared width, without changing opaque or missing values. */
export function fixedCode(value:string,width:number):string {
  return /^\d+$/.test(value)?value.padStart(width,'0'):value;
}

export function procedureParts(current:string,previous:string,feature:string,additional:string):[string,string] {
  return [
    fixedCode(current,2)+fixedCode(previous||(/^\d{1,2}$/.test(current)?'0':''),2),
    feature+fixedCode(additional,2),
  ];
}

/** Add the printed decimal places without converting to Number or losing precision. */
export function printAmount(value:string,places=2):string {
  const m=/^([+-]?\d+)(?:[.,](\d+))?$/.exec(value);
  if(!m) return value;
  const fraction=(m[2]??'').replace(/0+$/,'').padEnd(places,'0');
  return m[1]+(fraction?'.'+fraction:'');
}

/** Numeric code order; stars, leading zeroes and original strings stay in the output. */
export function compareDocumentCode(a:string,b:string):number {
  const normalized=(s:string)=>/^\d+$/.test(s.replace(/\*$/u,''))?s.replace(/\*$/u,'').replace(/^0+(?=\d)/u,''):null;
  const x=normalized(a),y=normalized(b);
  if(x===null||y===null) return x===y?a.localeCompare(b,'uk'):x===null?1:-1;
  return x.length-y.length||(x<y?-1:x>y?1:0);
}

/** ccd_47_base_type may be a currency or a physical unit. Omit only currency labels. */
const currencyNames=new Intl.DisplayNames(['uk'],{type:'currency',fallback:'none'});
export function paymentBaseUnit(unit:string):string {
  const label=unit.trim(), code=label.replace(/\.$/,'').toUpperCase();
  if ((/^[A-Z]{3}$/.test(code)&&currencyNames.of(code)) ||
    /^(?:грн|євро|дол\.?(?:\s*США)?|[₴$€£¥])$/iu.test(label.replace(/\.$/,''))) return '';
  return label;
}

export function printablePaymentRate(rate:string,unit:string):string {
  return [unit==='%'?stripFractionalZeros(rate):rate,unit].filter(Boolean).join(' ');
}

export type BoxBPayment=readonly [code:string, amount:string, payer:string, credit:string, other:string];
export function boxBPayment(row:Row):BoxBPayment {
  const code=formatPaymentCode(text(row.ccd_pay_code));
  const payer=text(row.ccd_payer);
  const credit=text(row.ccd_vat_cred_code);
  const other=[text(row.ccd_ndoc),text(row.ccd_pay_bank)].filter(Boolean).join(' / ');
  return [code,printAmount(text(row.ccd_pay_sum)),payer,code==='028'&&/^\d{8,12}$/.test(credit)&&!/^[0]+$/.test(credit)?'['+credit+']':'',other];
}
