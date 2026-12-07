type PrintLine = { text: string; offset: number; fits: boolean };

function wrapForBox(row:string,width:number,measure:(s:string)=>number):PrintLine[] {
  const lines:PrintLine[]=[];
  let base=0;
  for(const paragraph of row.split('\n')) {
    let text='',offset=base;
    for(const token of paragraph.matchAll(/\S+/gu)) {
      const word=token[0],at=base+token.index!;
      if(text&&measure(text+' '+word)<=width) { text+=' '+word; continue; }
      if(text) lines.push({text,offset,fits:true});
      if(measure(word)>width) {
        lines.push({text:word,offset:at,fits:false});
        text='';
      } else { text=word; offset=at; }
    }
    if(text) lines.push({text,offset,fits:true});
    else if(!paragraph.trim()) lines.push({text:'',offset:base,fits:true});
    base+=paragraph.length+1;
  }
  return lines;
}

/** Never put text already printed in the box into the addendum a second time.
 * Prose can continue at a word boundary. Document rows are kept intact. */
export function planBox(
  values:readonly string[],width:number,capacity:number,measure:(s:string)=>number,atomicRows=false,
):{ visible:string[]; remainder:string[] } {
  const rows=values.map(row=>wrapForBox(row,width,measure));
  if(rows.flat().length<=capacity&&rows.every(r=>r.every(l=>l.fits))) {
    return {visible:rows.flat().map(l=>l.text),remainder:[]};
  }
  const visible:string[]=[];
  const usable=Math.max(0,capacity-1);
  for(const [i,lines] of rows.entries()) {
    if(atomicRows&&(visible.length+lines.length>usable||lines.some(l=>!l.fits))) {
      return {visible,remainder:values.slice(i)};
    }
    for(const line of lines) {
      if(visible.length>=usable||!line.fits) {
        return {visible,remainder:[values[i].slice(line.offset).trimStart(),...values.slice(i+1)]};
      }
      visible.push(line.text);
    }
  }
  return {visible,remainder:[]};
}
