import PDFDocument from 'pdfkit';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import { MAIN_GRID, GOODS_GRID, SUPPLEMENT_GRID, type GridStroke } from './grid';
import type { DeclarationPrintData, PrintedGood, PrintBoxes, Supplement } from './model';

const WIDTH = 595.32, HEIGHT = 841.92;
const HEAD = '#20252b', LABEL = '#39434a', GRID = '#7c8588';
const BODY = 'Body', SMALL = 'Label';
const fonts = () => {
  const root = join(process.cwd(),'node_modules','dejavu-fonts-ttf','ttf');
  return { body:join(root,'DejaVuSansMono.ttf'), label:join(root,'DejaVuSans.ttf') };
};
type Doc = PDFKit.PDFDocument;
type Region = readonly [x:number,y:number,w:number,h:number];
type Box = readonly [id:string,label:string,x:number,y:number,w:number,h:number];
type Need = { box:string; item?:string; lines:string[] };
const badge = 'КОПІЯ З АРХІВУ MRNODE · БЕЗ ЕЛЕКТРОННОГО ПІДПИСУ';
const seeMore = 'Див. доповнення';

const MAIN: readonly Box[] = [
  ['2','Вантажовідправник / Експортер',55.3,39.7,260.8,72.4],
  ['8','Вантажоодержувач',55.3,112.1,260.8,72.2],
  ['9','Особа, відповідальна за фінансове врегулювання',316.1,112.1,261,48.1],
  ['14','Декларант / Представник',55.3,184.3,260.8,48.1],
  ['4','Відв. спец.',358.7,62.4,42.5,25.6],
  ['5','Товари',316.1,88,42.6,24.1],
  ['6','Всього паковань',358.7,88,56.6,24.1],
  ['7','Референтний номер',415.3,88,162,24.1],
  ['11','Країна, що торгує',365.8,160.2,28,24.1],
  ['12','Відомості про вартість',393.8,160.2,183.5,24.1],
  ['15','Країна відправлення / експорту',316.1,184.3,127.5,23.8],
  ['15а','Кр. відп. / експ. Код',443.6,184.3,65.3,23.8],
  ['17а','Країна признач. Код',508.9,184.3,68.4,23.8],
  ['17','Країна призначення',443.6,208.1,133.7,24.3],
  ['18','Транспортний засіб під час відправлення / прибуття',55.3,232.4,232.5,23.3],
  ['19','Конт.',287.8,232.4,28.3,23.3],
  ['20','Умови поставки',316.1,232.4,261.2,23.3],
  ['21','Активний транспортний засіб при перетині кордону',55.3,255.7,260.8,24.1],
  ['22','Валюта і загальна сума за рахунком',316.1,255.7,127.5,24.1],
  ['23','Обмінний курс',443.6,255.7,65.3,24.1],
  ['24','Характер угоди',508.9,255.7,68.4,24.1],
  ['25','Вид транспорту на кордоні',55.3,279.8,65.2,24.6],
  ['26','Вид транспорту в країні',120.5,279.8,65.3,24.6],
  ['27','Місце завантаження / вивантаження',185.8,279.8,130.3,24.6],
  ['28','Фінансові та банківські дані',316.1,279.8,261.2,49.1],
  ['29','Митниця виїзду / в’їзду',55.3,304.4,130.5,24.5],
  ['30','Місце розташування товарів',185.8,304.4,130.3,24.5],
  ['48','Відстрочення платежу',315,497.5,128.6,24.1],
  ['49','Ідентифікаційні дані складу',443.6,497.5,133.7,24.1],
  ['B','Подробиці розрахунків',315,521.6,262.3,96.4],
  ['50','Принципал',55.3,618,346,76.2],
  ['51','',55.3,694.2,346,20.1],
  ['52','Гарантія не дійсна для',55.3,714.3,346,24.2],
  ['53','Митниця призначення (та країна)',401.3,714.3,176,24.2],
  ['54','Місце і дата / Декларант',381.4,738.5,195.9,80.5],
];
const GOOD_BOXES: readonly Box[] = [
  ['31','Марковання та номери — паковання й опис товарів',55.3,0,289.2,107.7],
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
  ['43','МВ: код',545.8,96.4,31.5,24.1],
  ['44','',55.3,107.7,326.1,61.0],
  ['45','Коригування',494.8,120.5,82.5,24.1],
  ['46','Статистична вартість',466.3,144.6,111,24.1],
];
const MAIN_COLS: Record<string,readonly Region[]> = {
  '22':[[316.1,265.4,28.4,14.4],[344.5,265.4,99.1,14.4]],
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
  doc.font(SMALL).fontSize(4.7);
  const width=doc.widthOfString(str);
  const size=maxWidth && width>maxWidth ? 4.7*maxWidth/width : 4.7;
  pen(doc,x,y,str,size,SMALL,LABEL);
}
function drawGrid(doc:Doc,grid:readonly GridStroke[]) {
  doc.strokeColor(GRID);
  for (const [x,y,x2,y2,w] of grid) doc.lineWidth(Math.min(w,.46)).moveTo(x,y).lineTo(x2,y2).stroke();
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

function renderRegion(doc:Doc, region:Region, values:string[]|undefined, fontSize=7): string[] {
  if (!values?.length) return [];
  const [x,y,w,h]=region, pitch=fontSize*1.2;
  doc.font(BODY).fontSize(fontSize);
  const lines=printableLines(values,w-4,t=>doc.widthOfString(t));
  const fit=Math.max(1,Math.floor((h-2)/pitch));
  let written=lines;
  if (lines.length>fit) written=[...lines.slice(0,Math.max(0,fit-1)),doc.widthOfString(seeMore)<=w-4 ? seeMore : '↗'];
  written.forEach((s,i)=>pen(doc,x+2,y+i*pitch,s,fontSize));
  // On addenda keep the original text, including full unsplit identifiers and source line breaks.
  return lines.length>fit ? values : [];
}
function renderBoxes(doc:Doc, boxes:readonly Box[], rows:PrintBoxes, columns:PrintBoxes,
  regions:Record<string,readonly Region[]>, carry:Need[], y0=0,item?:string) {
  for (const [id,title,x,y,w,h] of boxes) {
    if (id !== '44') label(doc,x+1.5,y+y0+1.55,id==='31' ? title : title ? `${id}  ${title}` : id,w-3);
    let remaining:string[];
    if (regions[id] && columns[id]) {
      const rs=regions[id];
      remaining=rs.flatMap(([cx,cy,cw,ch],i)=>renderRegion(doc,[cx,cy+y0,cw,ch],columns[id][i]?[columns[id][i]]:[],6.8));
    } else {
      const size=id==='31'||id==='44'||id==='40' ? 6.8 : 7;
      remaining=renderRegion(doc,[x,y+y0+9,w,h-9],rows[id],size);
    }
    if (remaining.length) carry.push({box:id,item,lines:remaining});
  }
}
function paintPayments(doc:Doc, good:PrintedGood|undefined, x:number,y:number,h:number, carry:Need[]) {
  if (!good?.payments.length) return;
  const widths=[28.3,74,70.8,75,11.6];
  const cap=Math.max(0,Math.floor((h-12)/9));
  doc.font(BODY).fontSize(6.8);
  // Unusually long columns or many rows: preserve the exact table as labeled text in the addendum.
  let count=0;
  for (const [i,row] of good.payments.entries()) {
    if (i>=cap || row.some((v,j)=>doc.widthOfString(v)>widths[j]-(j===4?1.7:4) || v.includes('\n'))) break;
    let a=x;
    row.forEach((v,j)=>{pen(doc,a+(j===4?.85:2),y+10+i*9,v,6.8);a+=widths[j]});
    count++;
  }
  if (count<good.payments.length) {
    if (count<cap) pen(doc,x+3,y+10+count*9,seeMore,6.8);
    carry.push({box:'47',item:good.number,lines:good.payments.map(r=>`Вид: ${r[0]} | Основа: ${r[1]} | Ставка: ${r[2]} | Сума: ${r[3]} | СП: ${r[4]}`)});
  }
}
function paymentTitles(doc:Doc,x:number,y:number) {
  [0,28.3,102.3,173.1,248.1].forEach((d,i)=>label(doc,x+d+2,y,['Вид','Основа нарахування','Ставка','Сума','СП'][i]));
}

function addFront(doc:Doc, data:DeclarationPrintData, index:number, total:number, carry:Need[]) {
  label(doc,16,9,badge);
  label(doc,16,26,'УКРАЇНА');
  label(doc,320,28,'1  Д Е К Л А Р А Ц І Я');
  label(doc,404,22,'A  ПІДРОЗДІЛ ВІДПРАВЛЕННЯ / ЕКСПОРТУ / ПРИЗНАЧЕННЯ');
  for (const [j,x] of [316.1,344.5,358.7].entries()) {
    const v=data.columns['1']?.[j];
    if (v) {
      const w=j===0?28.4:j===1?14.2:42.5;
      const remaining=renderRegion(doc,[x,43,w,18],[v],7);
      if (remaining.length) carry.push({box:'1',lines:remaining});
    }
  }
  const rem=renderRegion(doc,[402,39,174,32],[data.mrn],8.6);
  if (rem.length && index===1) carry.push({box:'A',lines:rem});
  label(doc,318,64,'3  Форми');
  pen(doc,320,73,`${index} / ${total}`,8);
}
function goodsLabels(doc:Doc,y:number) {
  label(doc,16,y+2,'31  Паковання');
  label(doc,22,y+7,'та опис товарів');
  label(doc,16,y+110,'44  Додаткова');
  label(doc,22,y+116,'інформація');
  label(doc,22,y+122,'та документи');
}
function addSupplements(doc:Doc,mrn:string, entries:Supplement[]) {
  let n=0,y=0;
  const next=()=>{
    n++; doc.addPage({size:[WIDTH,HEIGHT],margin:0}); drawGrid(doc,SUPPLEMENT_GRID);
    label(doc,16,9,badge);
    label(doc,418,13,'ДОПОВНЕННЯ №');
    pen(doc,418,24,String(n),9);
    label(doc,418,36,'до митної декларації №');
    renderRegion(doc,[417,44,157,20],[mrn],7.6);
    label(doc,29,717,'КОНТРОЛЬ МИТНИЦЕЮ ВІДПРАВЛЕННЯ / ПРИЗНАЧЕННЯ');
    y=79;
  };
  const heading=(r:Supplement)=>r.item?`Товар № ${r.item} · графа ${r.box}`:`До графи ${r.box}`;
  for (const row of entries) {
    if (!n || y>666) next();
    doc.font(SMALL).fontSize(8);
    pen(doc,42,y,heading(row),8,SMALL);
    y+=13;
    doc.font(BODY).fontSize(8.2);
    const lines=printableLines(row.lines,WIDTH-88,s=>doc.widthOfString(s));
    for (const line of lines) {
      if (y>695) { next(); pen(doc,42,y,heading(row)+' (продовження)',8,SMALL);y+=13; }
      pen(doc,42,y,line,8.2);
      y+=10.5;
    }
    if (y<=698) { doc.strokeColor('#a8b0b4').lineWidth(.32).moveTo(42,y+1).lineTo(554,y+1).stroke(); }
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
      renderBoxes(doc,MAIN,data.header,data.columns,MAIN_COLS,carry);
      const mainGood=data.goods[0];
      goodsLabels(doc,328.9);
      renderBoxes(doc,GOOD_BOXES,mainGood.boxes,mainGood.columns,GOOD_COLS,carry,328.9,mainGood.number);
      label(doc,16,498.8,'47  Розрахунок');
      label(doc,21,504.6,'платежів');
      paymentTitles(doc,55.3,502.5); paintPayments(doc,mainGood,55.3,502.5,102,carry);
      label(doc,403.3,619.3,'C  МИТНИЦЯ ВІДПРАВЛЕННЯ');
      label(doc,15,740,'D/J  КОНТРОЛЬ МИТНИЦЕЮ ВІДПРАВЛЕННЯ / ПРИЗНАЧЕННЯ');
      for (let offset=1; offset<data.goods.length; offset+=3) {
        const items=data.goods.slice(offset,offset+3);
        doc.addPage({size:[WIDTH,HEIGHT],margin:0}); drawGrid(doc,GOODS_GRID); addFront(doc,data,2+Math.floor((offset-1)/3),total,carry);
        label(doc,57,41,'2  Вантажовідправник / Експортер');
        label(doc,169.4,41,'8  Одержувач');
        items.forEach((g,i)=>{
          const y=88+i*168.65;
          goodsLabels(doc,y);
          renderBoxes(doc,GOOD_BOXES,g.boxes,g.columns,GOOD_COLS,carry,y,g.number);
        });
        label(doc,16,595,'47  Розрахунок');
        label(doc,21,601,'платежів');
        const positions=[[55.3,599.5],[315,599.5],[55.3,718.6]];
        positions.forEach(([x,y],i)=>{paymentTitles(doc,x,y);paintPayments(doc,items[i],x,y,98,carry)});
        label(doc,434.5,775.3,'C  МИТНИЦЯ ВІДПРАВЛЕННЯ');
      }
      addSupplements(doc,data.mrn,[...data.supplements,...carry]);
      doc.end();
    } catch(e) {
      if (doc instanceof Readable) doc.destroy();
      reject(e);
    }
  });
}
