import PDFDocument from 'pdfkit';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { MAIN_GRID, GOODS_GRID, SUPPLEMENT_GRID, type GridStroke } from './grid';
import { transportColumns, type DeclarationPrintData, type PrintedGood, type PrintBoxes, type Supplement } from './model';
import { customsBarcode } from './barcode';
import { planBox } from './print-overflow';

const WIDTH = 595.32, HEIGHT = 841.92;
const HEAD = '#000000', LABEL = '#808080', GRID = '#808080';
const BODY = 'Body', SMALL = 'Label';
const fonts = () => {
  const root = join(process.cwd(),'assets','declaration-pdf');
  return { body:process.env.MRNODE_COURIER_NEW_FILE||join(root,'NimbusMonoPS-Regular.ttf'), label:join(root,'LiberationSans-Regular.ttf') };
};
type Doc = PDFKit.PDFDocument;
type Region = readonly [x:number,y:number,w:number,h:number];
type Box = readonly [id:string,label:string,x:number,y:number,w:number,h:number];
type Need = Supplement;
const badge = 'КОПІЯ З АРХІВУ MRNODE · БЕЗ ЕЛЕКТРОННОГО ПІДПИСУ';
const seeMore = 'Див. доп.';

const MAIN: readonly Box[] = [
  ['2','Вантажовідправник / Експортер',55.3,39.7,260.8,72.4],
  ['8','Вантажоодержувач',55.3,112.1,260.8,72.2],
  ['9','Особа, відповідальна за фінансове врегулювання',316.1,112.1,261,48.1],
  ['14','Декларант / Представник',55.3,184.3,260.8,48.1],
  ['4','Відв. спец.',358.7,62.4,42.5,25.6],
  ['5','Товари',316.1,88,42.6,24.1],
  ['6','Всього паковань',358.7,88,56.6,24.1],
  ['7','Референтний номер',415.3,88,162,24.1],
  ['10','',316.08,160.2,49.68,24.12],
  ['12','Відомості про вартість',415.32,160.2,162.48,24.12],
  ['15','Країна відправлення / експорту',316.1,184.3,127.5,23.8],
  ['15а','Кр. відп./експ. Код',443.64,184.32,65.28,23.76],
  ['17а','Країна признач. Код',508.92,184.32,68.88,23.76],
  ['16','',316.08,208.44,127.56,24],
  ['17','Країна призначення',443.6,208.1,133.7,24.3],
  ['18','Ідентифікація та країна реєстрації трансп. засобу під час відправлення/прибуття',55.3,232.4,232.5,23.3],
  ['19','Конт.',287.8,232.4,28.3,23.3],
  ['20','Умови поставки',316.1,232.4,261.2,23.3],
  ['21','Ідентифікація та країна реєстрації активного трансп. засобу при перетині кордону',55.3,255.7,260.8,24.1],
  ['22','Валюта і загальна сума за рахунком',316.1,255.7,127.5,24.1],
  ['23','Курс валюти',443.6,255.7,65.3,24.1],
  ['24','Характер угоди',508.9,255.7,68.4,24.1],
  ['25','Вид транспорту на кордоні',55.3,279.8,65.2,24.6],
  ['26','Вид транспорту в країні',120.5,279.8,65.3,24.6],
  ['27','Місце завантаження / вивантаження',185.8,279.8,130.3,24.6],
  ['30','Місце розташування товарів',185.8,304.4,130.3,24.5],
  ['48','Відстрочення платежу',315,497.5,128.6,24.1],
  ['49','Ідентифікаційні дані складу',443.6,497.5,133.7,24.1],
  ['B','Подробиці розрахунків',315,521.6,262.3,96.4],
  ['50','Принципал',55.3,618,346,76.2],
  ['51','',55.3,694.2,346,20.1],
  ['52','Гарантія не дійсна для',55.3,714.3,346,24.2],
  ['53','Митниця призначення (та країна)',401.3,714.3,176,24.2],
];
const GOOD_BOXES: readonly Box[] = [
  ['31','Марковання та номери — номер(и) контейнера — кількість і вид паковань',55.3,0,289.2,107.7],
  ['32','Товар №',344.5,0,36.9,24],
  ['33','Код товару',381.4,0,195.9,24],
  ['34','Код країни походження',381.4,24,62.2,24.1],
  ['35','Маса брутто (кг)',443.6,24,87.9,24.1],
  ['36','Преференція',531.5,24,45.8,24.1],
  ['37','Процедура',381.4,48.1,62.2,24.2],
  ['38','Маса нетто (кг)',443.6,48.1,87.9,24.2],
  ['39','Квота',531.5,48.1,45.8,24.2],
  ['40','Загальна декларація / попередній документ',381.4,72.3,195.9,24.1],
  ['41','Додаткові одиниці',381.4,96.4,84.9,24.1],
  ['42','Ціна товару',466.3,96.4,79.5,24.1],
  ['43','МВ',545.8,96.4,31.5,24.1],
  ['44','',55.3,107.7,326.1,61.0],
  ['45','Коригування',494.8,120.5,82.5,24.1],
  ['46','Статистична вартість',466.3,144.6,111,24.1],
];
const MAIN_COLS: Record<string,readonly Region[]> = {
  '20':[[316.08,241.9,28.44,13.8],[349.8,241.9,201.1,13.8],[552.84,243.84,24.96,12]],
  '22':[[316.1,265.4,28.4,14.4],[349.8,265.4,93.8,14.4]],
  '24':[[508.9,265.4,29.8,14.4],[538.7,265.4,38.6,14.4]],
};
const GOOD_COLS: Record<string,readonly Region[]> = {
  '33':[[381.4,9.6,62.2,14.4],[443.6,9.6,28.5,14.4],[472.1,9.6,66.6,14.4],[538.7,9.6,38.6,14.4]],
  '37':[[381.4,57.5,35.4,14.6],[416.8,57.5,26.8,14.6]],
};

function pen(doc:Doc,x:number,y:number,str:string,size=7,font=BODY,color=HEAD) {
  doc.font(font).fontSize(size).fillColor(color).text(str,x,y,{lineBreak:false});
}
function label(doc:Doc,x:number,y:number,str:string,maxWidth?:number) {
  doc.font(SMALL).fontSize(5);
  const width=doc.widthOfString(str);
  const size=maxWidth && width>maxWidth ? 5*maxWidth/width : 5;
  pen(doc,x,y,str,size,SMALL,LABEL);
}
function drawGrid(doc:Doc,grid:readonly GridStroke[]) {
  doc.strokeColor(GRID);
  for (const [x,y,x2,y2,w] of grid) doc.lineWidth(w).moveTo(x,y).lineTo(x2,y2).stroke();
}

/** Wrap without truncating long unbroken document numbers or splitting Unicode surrogate pairs. */
export function printableLines(raw:string[], max:number, measure:(text:string)=>number): string[] {
  const output:string[]=[];
  for (const paragraph of raw.flatMap(s=>s.replace(/\t/g,'  ').split('\n'))) {
    if (!paragraph) { output.push(''); continue; }
    let line='';
    for (const word of paragraph.trim().split(/\s+/u)) {
      const trial = line ? line+' '+word : word;
      if (measure(trial) <= max) { line=trial; continue; }
      if (line) { output.push(line); line=''; }
      if (measure(word) <= max) { line=word; continue; }
      for (const char of Array.from(word)) {
        if (line && measure(line+char)>max) { output.push(line); line=''; }
        line+=char;
      }
    }
    output.push(line);
  }
  return output;
}

function renderRegion(doc:Doc, region:Region, values:string[]|undefined, fontSize=7, atomicRows=false, alignment:boolean|'right'=false): string[] {
  if (!values?.length) return [];
  const [x,y,w,h]=region, pitch=fontSize*1.2;
  doc.font(BODY).fontSize(fontSize);
  const fit=Math.max(1,Math.floor((h-2)/pitch));
  const {visible,remainder}=planBox(values,w-4,fit,t=>doc.widthOfString(t),atomicRows);
  const written=remainder.length?[...visible,doc.widthOfString(seeMore)<=w-4?seeMore:'*']:visible;
  written.forEach((s,i)=>pen(doc,alignment==='right'?x+w-2-doc.widthOfString(s):alignment?x+(w-doc.widthOfString(s))/2:x+2,y+i*pitch,s,fontSize));
  return remainder;
}
function renderBoxes(doc:Doc, boxes:readonly Box[], rows:PrintBoxes, columns:PrintBoxes,
  regions:Record<string,readonly Region[]>, carry:Need[], y0=0,item?:string,graph31?:PrintedGood['graph31'], parties?:DeclarationPrintData['parties']) {
  for (const [id,title,x,y,w,h] of boxes) {
    if(id==='44'||id==='B') continue;
    const labelId=id==='15а'?'15':id==='17а'?'17':id;
    label(doc,x+1.5,y+y0+1.55,id==='31'?title:id==='34'?'34  Код країни':title?`${labelId}  ${title}`:labelId,w-3);
    let remaining:string[];
    if (parties?.[id] && ['2','8','9','14'].includes(id)) {
      const [first,...additional]=parties[id];
      if (!first) continue;
      label(doc,x+111.4,y+1.55,'№');
      const top=renderRegion(doc,[x+147.3,y-.1,w-149,13.3],[first.top].filter(Boolean),11.5,true);
      const size=id==='9'?8.7:id==='14'?9:9.3;
      const reservedBottom=first.bottom?12:0;
      let body=renderRegion(doc,[x+.8,y+12,w-2,h-12-reservedBottom],first.lines,size);
      const bottom=renderRegion(doc,[x+.8,y+h-12,w-2,12],[first.bottom].filter(Boolean),9.3,true);
      if (additional.length&&!body.length&&!top.length&&!bottom.length) {
        body=renderRegion(doc,[x+.8,y+12,w-2,h-12-reservedBottom],[...first.lines,seeMore],size).filter(s=>s!==seeMore);
      }
      remaining=[...top,...body,...bottom,...additional.flatMap(p=>[p.top,...p.lines,p.bottom].filter(Boolean))];
    }
    else if(id==='50') remaining=[
      ...renderRegion(doc,[97.7,y-.2,176,14],columns['50-id'],11.5,true),
      ...renderRegion(doc,[56.2,y+10,342,51],columns['50-body'],8.1),
    ];
    else if(id==='12') remaining=renderRegion(doc,[x,y+y0+9.8,w,h-9.8],rows[id],11.5,true,true);
    else if(id==='52') remaining=[
      ...renderRegion(doc,[x,y+9,325,14],columns[id]?.[0]?[columns[id][0]]:[],8.2,true),
      ...renderRegion(doc,[381.36,y+10.5,19.8,12],columns[id]?.[1]?[columns[id][1]]:[],8.2,true),
    ];
    else if(id==='30') remaining=renderRegion(doc,[194.08,314.4,120.7,14.4],rows[id],11.5,true);
    else if(id==='34') {
      label(doc,389.7,y+y0+7.5,'походж.');
      label(doc,383.5,y+y0+18,'a');
      label(doc,418.9,y+y0+18,'b');
      remaining=renderRegion(doc,[386.8,y+y0+10.9,28,13.2],rows[id],11.5,true);
    }
    else if(id==='43') {
      label(doc,547.5,y+y0+7.5,'Код');
      label(doc,561,y+y0+1.55,'МВ');
      remaining=renderRegion(doc,[x,y+y0+11,w,h-11],rows[id],8.2,true);
    }
    else if(id==='36') remaining=renderRegion(doc,[533.8,y+y0+9.9,42.3,14.1],rows[id],7.05,true);
    else if(id==='31'&&graph31) {
      const size=9.4, pitch=size*1.14, top=y+y0+8;
      const maxLines=Math.floor((h-11)/pitch);
      const suffix=[graph31.notice,...graph31.numberedRows].filter(Boolean);
      doc.font(BODY).fontSize(size);
      const width=w-4, measure=(line:string)=>doc.widthOfString(line);
      const suffixLines=printableLines(suffix,width,measure);
      if(suffixLines.length>=maxLines-1) {
        // Several packaging/container lines: the ordered whole can continue
        // on the addendum rather than hiding or reordering any data.
        remaining=renderRegion(doc,[x,top,w,h-9],rows[id],size);
      } else {
        // Keep the invoice reference (end of point 1) before points 2 and 3.
        const startLines=maxLines-suffixLines.length;
        const desc=planBox(graph31.description?[graph31.description]:[],width,startLines,measure);
        const visible=[...desc.visible,...(desc.remainder.length?[seeMore]:[]),...suffixLines];
        visible.forEach((line,i)=>pen(doc,x+2,top+i*pitch,line,size));
        remaining=desc.remainder;
      }
    }
    else if (regions[id] && columns[id]) {
      const rs=regions[id];
      const size=id==='22'||id==='33'||id==='20' ? 11.5 : id==='24'?9.5:id==='37'?9:8.2;
      remaining=rs.flatMap(([cx,cy,cw,ch],i)=>renderRegion(doc,[cx,cy+y0,cw,ch],columns[id][i]?[columns[id][i]]:[],id==='20'&&i===2?8.2:size,true));
    } else {
      const size=id==='31' ? 8.6 : id==='40' ? 7.8 : id==='23' ? 8.8 : ['2','8','9','14','7','35','38','41','42','45','46'].includes(id) ? 9.3 : 8.2;
      const isCountry=id==='15а'||id==='17а',offset=isCountry?11.6:9;
      if(isCountry) {
        label(doc,x+1.35,y+y0+16,'a');
        label(doc,x+39,y+y0+16,'b');
      }
      const numeric=['35','38','42','45','46'].includes(id);
      const inset=numeric?(id==='35'||id==='38'?15:6):isCountry?12:0;
      remaining=renderRegion(doc,[x+(isCountry?7.5:0),y+y0+offset+(numeric?1.6:0),w-inset,h-offset-(numeric?1.6:0)],rows[id],size,id==='40'||id==='B',numeric?'right':false);
    }
    if (remaining.length) carry.push({box:id,item,lines:remaining});
  }
}

function renderHeaderDetails(doc:Doc,data:DeclarationPrintData,carry:Need[]) {
  label(doc,367.9,161.25,'11  Країна, що торг./',45);
  label(doc,396.2,165.4,'Країна',19);
  label(doc,396.2,169.6,'виробн.',19);
  const tradeRest=renderRegion(doc,[370,170.8,23.4,13.2],data.header['11'],10.7,true);
  if(tradeRest.length) carry.push({box:'11',lines:tradeRest});
  label(doc,318.4,280.9,'28  Фінансові та банківські дані');
  const bankRest=renderRegion(doc,[316.08,287.9,260.8,40.7],data.header['28'],10);
  if(bankRest.length) carry.push({box:'28',lines:bankRest});
  label(doc,57.5,305.8,'29  Митниця виїзду/в’їзду');
  for(const [i,line] of (data.header['29']??[]).entries()){
    if(i===0) {
      const leftover=renderRegion(doc,[55.32,310.5,129.5,10],[line],9.1,true,true);
      if(leftover.length) carry.push({box:'29',lines:leftover});
    } else {
      doc.font(SMALL).fontSize(7.2);
      const width=doc.widthOfString(line);
      if(width<=126) pen(doc,57.5,320,line,7.2,SMALL);
      else if(width<=148) pen(doc,57.5,320,line,7.2*126/width,SMALL);
      else {
        pen(doc,57.5,320,seeMore,7.2,SMALL);
        carry.push({box:'29',lines:[line]});
      }
    }
  }
}

const documentSizes=[8.7,9.25,8.45,8.0] as const;
function renderDocumentRows(doc:Doc,good:PrintedGood,baseY:number,carry:Need[]) {
  const slots=[[61.5,28.5],[91.5,202],[297.7,41],[341.7,38.5]] as const;
  const rows=good.documents;
  const maxRows=6;
  const wideAt=rows.findIndex(row=>row.some((v,i)=>{
    doc.font(BODY).fontSize(documentSizes[i]);
    return v.includes('\n')||doc.widthOfString(v)>slots[i][1];
  }));
  let count=Math.min(maxRows,wideAt<0?rows.length:wideAt);

  rows.slice(0,count).forEach((row,i)=>row.forEach((v,j)=>{
    if(v) pen(doc,slots[j][0],baseY+108+8.8*i,v,documentSizes[j]);
  }));
  if(count<rows.length) {
    pen(doc,182,Math.min(baseY+159,baseY+108+8.8*count),seeMore,7.8);
    const documentRows=rows.slice(count);
    carry.push({box:'44',item:good.number,lines:documentRows.map(r=>r.filter(Boolean).join('  ')),documentRows});
  }
}

function renderTransport(doc:Doc,data:DeclarationPrintData,carry:Need[]) {
  for (const [box,split,right,top] of [['18',259.44,287.76,243.84],['21',287.76,316.08,267.96]] as const) {
    const t=data.transport[box];
    const {columns:[names,countries],sourceLines}=t;
    if (!sourceLines.length) continue;
    const nameWidth=split-55.32-5, countryWidth=right-split-4;
    doc.font(BODY).fontSize(9);
    const fits=(rows:string[],width:number)=>rows.length<=1&&rows.every(x=>!/[\r\n]/.test(x)&&doc.widthOfString(x)<=width);
    let shownName=names[0],shownCountry=countries[0];
    if (!fits(names,nameWidth)||!fits(countries,countryWidth)) {
      let count=t.rows.length-1;
      shownName=seeMore; shownCountry='';
      for (;count>0;count--) {
        const [ns,cs]=transportColumns(t.rows.slice(0,count),t.slash);
        const mark=ns[0]?ns[0]+'  '+seeMore:seeMore;
        if(ns.length<=1&&fits([mark],nameWidth)&&fits(cs,countryWidth)) {
          shownName=mark;shownCountry=cs[0];break;
        }
      }
      carry.push({box,lines:sourceLines.slice(count)});
    }
    if(shownName) pen(doc,57.32,top,shownName,9);
    if(shownCountry) pen(doc,split+2+(countryWidth-doc.widthOfString(shownCountry))/2,top,shownCountry,9);
  }
}

function barcode(doc:Doc,mrn:string) {
  const runs=customsBarcode(mrn);
  if(!runs) return false;
  const total=runs.reduce((a,b)=>a+b,0), scale=Math.min(.67,167/(total+20));
  let x=401.5+10*scale;
  for(const [i,n] of runs.entries()) {
    if(i%2===0) doc.rect(x,37,n*scale,22.5);
    x+=n*scale;
  }
  doc.fill(HEAD);
  return true;
}

function copyLegends(doc:Doc,front:boolean) {
  if(front) {
    for(const y of [44.5,308.2]) {
      pen(doc,20.75,y,'3',12,SMALL,LABEL);
      pen(doc,43.45,y,'8',12,SMALL,LABEL);
    }
    for(const [x,text] of [[18.4,'Примірник для відправника/експортера'],[41.1,'Примірник для одержувача']] as const) {
      doc.font(SMALL).fontSize(8);
      const y=175+doc.widthOfString(text)/2;
      doc.save().rotate(-90,{origin:[x,y]});
      pen(doc,x,y,text,8,SMALL,LABEL);
      doc.restore();
    }
  } else {
    pen(doc,437.4,730.2,'3',12,SMALL,LABEL);
    pen(doc,437.4,751.6,'8',12,SMALL,LABEL);
    pen(doc,488.5,727.4,'Примірник для',8,SMALL,LABEL);
    pen(doc,471,734.4,'відправника/експортера',8,SMALL,LABEL);
    pen(doc,465,750.0,'Примірник для одержувача',8,SMALL,LABEL);
  }
}
function paintPayments(doc:Doc, good:PrintedGood|undefined, x:number,y:number,h:number, carry:Need[]) {
  if (!good?.payments.length) return;
  const widths=[28.3,74,70.8,75,11.6];
  const cap=Math.max(0,Math.floor((h-12)/9));
  doc.font(BODY).fontSize(6.8);
  // Unusually long columns or many rows: preserve the exact table as labeled text in the addendum.
  const firstWide=good.payments.findIndex(row=>row.some((v,j)=>doc.widthOfString(v)>widths[j]-(j===4?1.7:4)||v.includes('\n')));
  let count=Math.min(cap,firstWide<0?good.payments.length:firstWide);
  if(count<good.payments.length&&count===cap) count=Math.max(0,cap-1);
  for (const [i,row] of good.payments.slice(0,count).entries()) {
    let a=x;
    row.forEach((v,j)=>{
      const adjusted=j===0?(widths[j]-doc.widthOfString(v))/2:
        j===4?.85:widths[j]-2-doc.widthOfString(v);
      pen(doc,a+adjusted,y+10+i*9,v,6.8);a+=widths[j];
    });
  }
  if (count<good.payments.length) {
    if (count<cap) pen(doc,x+3,y+10+count*9,seeMore,6.8);
    carry.push({box:'47',item:good.number,lines:good.payments.slice(count).map(r=>`Вид: ${r[0]} | Основа: ${r[1]} | Ставка: ${r[2]} | Сума: ${r[3]} | СП: ${r[4]}`)});
  }
}
function paymentTitles(doc:Doc,x:number,y:number) {
  [0,28.3,102.3,173.1,248.1].forEach((d,i)=>label(doc,x+d+2,y,['Вид','Основа нарахування','Ставка','Сума','СП'][i]));
}

function renderBoxB(doc:Doc,data:DeclarationPrintData,carry:Need[]) {
  label(doc,316.9,522.6,'B  ПОДРОБИЦІ РОЗРАХУНКІВ');
  const rows=data.paymentSummary;
  const x=[317.5,365,438,498], widths=[43,60,58,78];
  const size=8.8,perRow=10,maxRows=8;
  doc.font(SMALL).fontSize(size);
  const fits=rows.findIndex(row=>
    !!row[4]||row.slice(0,4).some((v,i)=>v.includes('\n')||doc.widthOfString(v)>widths[i]));
  let count=Math.min(rows.length,maxRows,fits<0?rows.length:fits);

  rows.slice(0,count).forEach((row,i)=>row.slice(0,4).forEach((v,j)=>{
    if(v) pen(doc,x[j]+(j===1?widths[j]-doc.widthOfString(v):0),536.3+perRow*i,v,size,SMALL);
  }));
  if(count<rows.length) {
    pen(doc,x[0],536.3+perRow*count,seeMore,size,SMALL);
    carry.push({box:'B',lines:rows.slice(count).map(row=>row.filter(Boolean).join('  '))});
  }
}

function addFront(doc:Doc, data:DeclarationPrintData, index:number, total:number, carry:Need[]) {
  const front=index===1;
  pen(doc,16,9,badge,5,SMALL,'#495057');
  pen(doc,16,25,'УКРАЇНА',8,SMALL,LABEL);
  label(doc,320,28,'1  Д Е К Л А Р А Ц І Я');
  label(doc,404.8,22,'A  ПІДРОЗДІЛ ВІДПРАВЛЕННЯ/ЕКСПОРТУ/ПРИЗНАЧЕННЯ');
  for (const [j,x] of [316.1,344.5,358.7].entries()) {
    const v=data.columns['1']?.[j];
    if (v) {
      const w=j===0?28.4:j===1?14.2:42.5;
      doc.font(BODY).fontSize(9.4);
      const width=doc.widthOfString(v);
      if(width<=w-2&&!v.includes('\n')) pen(doc,x+(w-width)/2,front?47:36.5,v,9.4);
      else {
        pen(doc,x+w/2-2,front?47:36.5,'*',7,SMALL);
        if(front) carry.push({box:'1',lines:[v]});
      }
    }
  }
  const withBarcode=front&&barcode(doc,data.mrn);
  const rem=renderRegion(doc,[401,withBarcode?58.9:31.1,175,17],[data.mrn],11.5);
  if(front) pen(doc,403,74.4,'Електронне декларування',11.5);
  else {
    pen(doc,334.4,56,'C',8,SMALL,LABEL);
    pen(doc,382.6,56,'BIS',8,SMALL,LABEL);
    pen(doc,366.6,70.5,'3',12,SMALL,LABEL);
    pen(doc,389.3,70.5,'8',12,SMALL,LABEL);
  }
  if (rem.length && front) carry.push({box:'A',lines:rem});
  label(doc,318,64,'3  Форми');
  pen(doc,319.4,73,String(index),11.5);
  pen(doc,345.2,73,String(total),11.5);
  copyLegends(doc,front);
}
function goodsLabels(doc:Doc,y:number) {
  label(doc,16,y+2,'31  Паковання');
  label(doc,22,y+7,'та опис товарів');
  label(doc,16,y+110,'44  Додаткова');
  label(doc,22,y+116,'інформація');
  label(doc,22,y+122,'/Оформлені');
  label(doc,22,y+128,'документи');
  label(doc,22,y+134,'/Сертифіка-');
  label(doc,22,y+140,'ти та авто-');
  label(doc,22,y+146,'ризації');
}

function blankGoods(doc:Doc,y:number) {
  // §3.11 of Order 651: 8 and 2 Cyrillic X marks, only in the first two
  // subdivisions of box 33 of an unused MD-3 goods slot.
  renderBoxes(doc,GOOD_BOXES,{}, {'33':['ХХХХХХХХ','ХХ']},GOOD_COLS,[],y);
}

function frontFooter(doc:Doc,data:DeclarationPrintData,carry:Need[]) {
  label(doc,159.6,609.1,'Усього:');
  label(doc,93.3,619.3,'№');
  label(doc,315.5,619,'Підпис:');
  label(doc,57.5,680,'представлений');
  label(doc,57.5,684.5,'Місце і дата:');
  label(doc,382.7,715.5,'Код');
  label(doc,318.3,739.4,'Печатка:');
  for(const [x,y,txt] of [[16.4,749.3,'Результат:'],[16.4,759.3,'Накладання пломби:'],[151.1,759.3,'Номер:'],[16.4,769.1,'Тип:'],[16.4,779.1,'Строк доставки (дата):'],[16.4,789,'Підпис:']] as const) {
    label(doc,x,y,txt);
  }
  renderRegion(doc,[89,777.6,147,11],data.columns['delivery-deadline'],8,true);
  label(doc,383.5,739.5,'54  Місце і дата:');
  label(doc,389.2,765.5,'Підпис і прізвище декларанта/представника:');
  const rest=[
    ...renderRegion(doc,[381.4,746.3,195.9,20],data.columns['54-date'],7.2),
    ...renderRegion(doc,[381.4,773,195.9,50],data.columns['54-person'],8.2,true),
  ];
  if(rest.length) carry.push({box:'54',lines:rest});
}

function addSupplements(doc:Doc,data:DeclarationPrintData, entries:Supplement[]) {
  let n=0,y=0;
  const next=()=>{
    n++; doc.addPage({size:[WIDTH,HEIGHT],margin:0}); drawGrid(doc,SUPPLEMENT_GRID);
    pen(doc,16,13,badge,5,SMALL,'#495057');
    pen(doc,63.7,3.3,'УКРАЇНА',8,SMALL,LABEL);
    label(doc,416.2,2.6,'Доповнення №');
    pen(doc,431.2,19,String(n),10);
    label(doc,416.2,39.4,'до МД №');
    renderRegion(doc,[429.2,52.9,154,13],[data.mrn],10,true);
    label(doc,29.2,714,'КОНТРОЛЬ МИТНИЦЕЮ ВІДПРАВЛЕННЯ/ПРИЗНАЧЕННЯ');
    label(doc,318.4,714,'Печатка:');
    label(doc,394.8,714,'Місце і дата:');
    label(doc,394.8,742.3,'Підпис і прізвище декларанта/представника:');
    const footer=([rows,top,maxLines]:[string[]|undefined,number,number])=>{
      doc.font(BODY).fontSize(9);
      const lines=printableLines(rows??[],183,s=>doc.widthOfString(s));
      const size=lines.length<=maxLines?9:7;
      doc.font(BODY).fontSize(size);
      const full=printableLines(rows??[],183,s=>doc.widthOfString(s));
      full.forEach((line,i)=>pen(doc,401.2,top+i*Math.min(size*1.18,(maxLines*10)/Math.max(1,full.length)),line,size));
    };
    footer([data.columns['54-date'],723,2]);
    footer([data.columns['54-person'],756,6]);
    y=66;
  };
  const heading=(r:Supplement)=>r.item?`Товар №${r.item} до графи ${r.box}:`:`До графи ${r.box}:`;
  for (const row of entries) {
    if (!n || y>666) next();
    pen(doc,71.2,y,heading(row),10);
    y+=11.4;
    if (row.documentRows) {
      for(const rawRow of row.documentRows) {
        doc.font(BODY).fontSize(9.8);
        const pieces=printableLines([rawRow[1]],326,s=>doc.widthOfString(s));
        for(const [i,line] of pieces.entries()) {
          if(y>695) { next();pen(doc,71.2,y,heading(row)+' (продовження)',10);y+=11.4; }
          if(i===0) {
            pen(doc,71.2,y,rawRow[0],9.8);
            pen(doc,445,y,rawRow[2],9.8);
            pen(doc,502,y,rawRow[3],9.8);
          }
          pen(doc,111,y,line,9.8);y+=11.4;
        }
      }
      y+=11;
      continue;
    }
    doc.font(BODY).fontSize(9.8);
    const lines=printableLines(row.lines,495,s=>doc.widthOfString(s));
    for (const line of lines) {
      if (y>695) { next(); pen(doc,71.2,y,heading(row)+' (продовження)',10);y+=11.4; }
      pen(doc,71.2,y,line,9.8);
      y+=11.4;
    }
    if (y<=698) { doc.save().strokeColor(GRID).lineWidth(.24).dash(2,{space:2}).moveTo(71.2,y+1).lineTo(558,y+1).stroke().restore(); }
    y+=11;
    if (n>500) throw new Error('PDF exceeds page budget');
  }
}

export function renderDeclarationPdf(data:DeclarationPrintData):Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({autoFirstPage:false,margin:0,info:{Title:'Копія митної декларації MRNode',Creator:'MRNode'}});
    const output:Buffer[]=[];
    doc.on('data',(buf:Buffer)=>output.push(buf));
    doc.once('end',()=>resolve(Buffer.concat(output)));
    doc.once('error',reject);
    try {
      const f=fonts();
      doc.registerFont(BODY,f.body);doc.registerFont(SMALL,f.label);
      const carry:Need[]=[];
      const total=1+Math.ceil((data.goods.length-1)/3);
      doc.addPage({size:[WIDTH,HEIGHT],margin:0});
      drawGrid(doc,MAIN_GRID); addFront(doc,data,1,total,carry);
      renderBoxes(doc,MAIN,data.header,data.columns,MAIN_COLS,carry,0,undefined,undefined,data.parties);
      renderHeaderDetails(doc,data,carry);
      renderTransport(doc,data,carry);
      const mainGood=data.goods[0];
      goodsLabels(doc,328.9);
      renderBoxes(doc,GOOD_BOXES,mainGood.boxes,mainGood.columns,GOOD_COLS,carry,328.9,mainGood.number,mainGood.graph31);
      renderDocumentRows(doc,mainGood,328.9,carry);
      label(doc,16,498.8,'47  Розрахунок');
      label(doc,21,504.6,'податків');
      paymentTitles(doc,55.3,502.5); paintPayments(doc,mainGood,55.3,502.5,102,carry);
      renderBoxB(doc,data,carry);
      label(doc,403.3,619.3,'C  МИТНИЦЯ ВІДПРАВЛЕННЯ');
      label(doc,15,740,'D/J  КОНТРОЛЬ МИТНИЦЕЮ ВІДПРАВЛЕННЯ / ПРИЗНАЧЕННЯ');
      frontFooter(doc,data,carry);
      for (let offset=1; offset<data.goods.length; offset+=3) {
        const items=data.goods.slice(offset,offset+3);
        doc.addPage({size:[WIDTH,HEIGHT],margin:0}); drawGrid(doc,GOODS_GRID); addFront(doc,data,2+Math.floor((offset-1)/3),total,carry);
        label(doc,57,41,'2  Вантажовідправник / Експортер');
        label(doc,169.4,41,'8  Одержувач');
        for(let i=0;i<3;i++){
          const g=items[i];
          const y=88+i*168.65;
          goodsLabels(doc,y);
          if(g) {
            renderBoxes(doc,GOOD_BOXES,g.boxes,g.columns,GOOD_COLS,carry,y,g.number,g.graph31);
            renderDocumentRows(doc,g,y,carry);
          }
          else blankGoods(doc,y);
        }
        label(doc,16,595,'47  Розрахунок');
        label(doc,21,601,'податків');
        const positions=[[55.3,599.5],[315,599.5],[55.3,718.6]];
        const slots=['першому','другому','третьому'];
        positions.forEach(([x,y],i)=>{
          paymentTitles(doc,x,y);
          paintPayments(doc,items[i],x,y,98,carry);
          label(doc,x+29,y+110,`Усього по ${slots[i]} товару:`);
        });
        label(doc,317,718.6,'Вид');
        label(doc,348,718.6,'Сума');
        label(doc,422,718.6,'СП');
        label(doc,435,718.6,'<--- УСЬОГО');
        label(doc,351,829.2,'Усього:');
        label(doc,434.5,775.3,'C  МИТНИЦЯ ВІДПРАВЛЕННЯ');
      }
      const originalText=new Set(data.supplements.flatMap(r=>r.lines.map(line=>JSON.stringify([r.box,r.item,line.trim()]))));
      // Preserve official archive notes. If exactly the same row was also
      // generated as overflow for the same graph/item, omit the duplicate.
      const extra=carry.map(r=>{
        const ids=r.lines.flatMap((line,i)=>originalText.has(JSON.stringify([r.box,r.item,line.trim()]))?[]:[i]);
        return {...r,lines:ids.map(i=>r.lines[i]),documentRows:r.documentRows&&ids.map(i=>r.documentRows![i])};
      })
        .filter(r=>r.lines.length);
      addSupplements(doc,data,[...data.supplements,...extra]);
      doc.end();
    } catch(e) {
      if (doc instanceof Readable) doc.destroy();
      reject(e);
    }
  });
}
