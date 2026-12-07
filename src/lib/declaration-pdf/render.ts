import PDFDocument from 'pdfkit';
import { Readable } from 'node:stream';
import { join } from 'node:path';
import type { DeclarationPrintData, Supplement } from './model';
import { WIDTH, HEIGHT, BODY, SMALL, NARROW, paintFirstSheet, paintOtherGoodsSheets, addSupplements } from './face';
export { printableLines } from './print-overflow';

const fonts = () => {
  const root = join(process.cwd(),'assets','declaration-pdf');
  return { body:process.env.MRNODE_COURIER_NEW_FILE||join(root,'NimbusMonoPS-Regular.ttf'), label:join(root,'LiberationSans-Regular.ttf'), narrow:join(root,'LiberationSansNarrow-Regular.ttf') };
};
export function renderDeclarationPdf(data:DeclarationPrintData):Promise<Buffer> {
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({autoFirstPage:false,margin:0,info:{Title:'Копія митної декларації MRNode',Creator:'MRNode'}});
    const output:Buffer[]=[];
    doc.on('data',(buf:Buffer)=>output.push(buf));
    doc.once('end',()=>resolve(Buffer.concat(output)));
    doc.once('error',reject);
    try {
      const f=fonts();
      doc.registerFont(BODY,f.body);doc.registerFont(SMALL,f.label);doc.registerFont(NARROW,f.narrow);
      const carry:Supplement[]=[];
      const total=1+Math.ceil((data.goods.length-1)/3);
      doc.addPage({size:[WIDTH,HEIGHT],margin:0});
      paintFirstSheet(doc,data,data.goods[0],total,carry);
      paintOtherGoodsSheets(doc,data,total,carry);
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
