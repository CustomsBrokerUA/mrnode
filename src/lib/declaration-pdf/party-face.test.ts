import { expect, it } from 'vitest';
import { composeScreenFace } from './screen-face';
import { paintFirstSheet, type FacePen } from './face';
import { projectDeclarationPdf, type PrintParty, type Supplement } from './model';
import { sampleXml } from './fixture.testdata';

const more = 'Див. доп.';

function paintRecipients(parties: PrintParty[]) {
  const data = projectDeclarationPdf(sampleXml, null)!;
  data.parties['8'] = parties;
  const drawn: Array<{ text:string; x:number; y:number }> = [];
  const node = new Proxy({} as FacePen, {
    get: (_target, key) => {
      if (key === 'text') return (text:string,x:number,y:number) => { drawn.push({text,x,y}); return node; };
      if (key === 'widthOfString') return (text:string) => text.length * 7;
      return () => node;
    },
  });
  const carry: Supplement[] = [];
  paintFirstSheet(node,data,data.goods[0],1,carry);
  const box = drawn.filter(r=>r.x>=55.3 && r.x<316.1 && r.y>=112 && r.y<184.3).map(r=>r.text);
  return { box, carry:carry.filter(r=>r.box==='8').flatMap(r=>r.lines), data };
}

it('paints the first recipient only once and sends each later recipient to the addendum', () => {
  const { box, carry, data } = paintRecipients([
    { top:'CZ/0000000000', lines:['FIRST RECIPIENT','FIRST ADDRESS'], bottom:'FIRST REFERENCE' },
    { top:'PL/0000000000', lines:['SECOND RECIPIENT','SECOND ADDRESS'], bottom:'' },
    { top:'', lines:['THIRD RECIPIENT'], bottom:'' },
  ]);
  expect(box.filter(t=>t==='FIRST RECIPIENT')).toHaveLength(1);
  expect(box.filter(t=>t==='FIRST ADDRESS')).toHaveLength(1);
  expect(box.filter(t=>t===more)).toHaveLength(1);
  expect(carry).toEqual(['PL/0000000000','SECOND RECIPIENT','SECOND ADDRESS','THIRD RECIPIENT']);
  expect(composeScreenFace(data,data.goods[0]).filter(mark=>mark.kind==='text' && mark.content==='FIRST RECIPIENT')).toHaveLength(1);
});

it('makes room for the marker without losing the unprinted tail of a full first recipient', () => {
  const { box, carry } = paintRecipients([
    { top:'CZ/0000000000', lines:['ONE','TWO','THREE','FOUR','FIVE'], bottom:'' },
    { top:'', lines:['EXTRA'], bottom:'' },
  ]);
  expect(box.filter(t=>['ONE','TWO','THREE','FOUR','FIVE',more].includes(t))).toEqual(['ONE','TWO','THREE','FOUR',more]);
  expect(carry).toEqual(['FIVE','EXTRA']);
});

it('uses one marker for the whole graph when both identifier and recipient content overflow', () => {
  const identifier = 'LONG IDENTIFIER 12345678901234567890';
  const { box, carry } = paintRecipients([
    { top:identifier, lines:['RECIPIENT'], bottom:'' },
    { top:'', lines:['EXTRA'], bottom:'' },
  ]);
  expect(box.filter(t=>t===more)).toHaveLength(1);
  expect(carry).toEqual([identifier,'EXTRA']);
});
