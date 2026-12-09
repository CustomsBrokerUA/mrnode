'use client';

import { useEffect, useMemo, useState } from 'react';
import { WIDTH, HEIGHT, MAIN, GOOD_BOXES } from '@/lib/declaration-pdf/face';
import { composeScreenFace, FACES, type MeasureFace } from '@/lib/declaration-pdf/screen-face';
import type { DeclarationPrintData, PrintedGood } from '@/lib/declaration-pdf/model';
import { FORM_FIELDS } from './form-fields';
import styles from './pilot-declaration.module.css';

const extra: Record<string,readonly [number, number, number, number]> = {
  A:[399.72,17,178.1,70.96],
  '1':[316.08,27,83.64,36.84], '3':[316.08,63.84,42.6,24.12],
  '11':[365.76,160.2,49.56,24.12], '28':[316.08,279.84,261.72,49.08],
  '29':[55.32,304.44,130.44,24.48], '47':[14.28,497.52,300.48,120.48],
  C:[401.16,618,175.8,96.36], 'D/J':[14.28,738.48,367.08,62.4],
  '54':[381.36,738.48,195.6,62.4],
};
const fields = [...MAIN.map(([k,,x,y,w,h])=>[k,[x,y,w,h]] as const),
  ...GOOD_BOXES.map(([k,,x,y,w,h])=>[k,[x,y+328.92,w,h]] as const)];
const geometry = new Map<string, readonly number[]>([...fields, ...Object.entries(extra)]);

export function PrintFace({ data, good, metric, selected, select, rateLoading }: {
  data: DeclarationPrintData; good: PrintedGood; metric: string | null; selected: string | null;
  select: (graph: string, target: SVGElement, pointerClick?: boolean) => void; rateLoading: boolean;
}) {
  const measure = useFontMeasurement();
  const printed = useMemo(() => composeScreenFace(data, good, measure), [data, good, measure]);
  return <svg className={`${styles.paper} ${styles.printFace}`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
    role="group" aria-label="Бланк першої сторінки митної декларації" data-layout="customs-print">
    <g aria-hidden="true" pointerEvents="none">
      {printed.map((m,i) => m.kind==='line'
        ? <line key={i} x1={m.from[0]} y1={m.from[1]} x2={m.to[0]} y2={m.to[1]} stroke={m.color} strokeWidth={m.width}/>
        : m.kind==='rect' ? <rect key={i} x={m.x} y={m.y} width={m.width} height={m.height} fill={m.color}/>
        : <text key={i} x={m.x} y={m.y} transform={m.rotate} fontFamily={FACES[m.font].family}
            fontSize={m.size} fill={m.color} xmlSpace="preserve">{m.content}</text>)}
    </g>
    {metric !== null && <g aria-label={`Митна вартість USD за кг нетто: ${metric}`}>
      <text x="383.5" y="456.5" fontSize="5" fill="#627086" fontFamily="MRNodePaperLabel">Митна вартість · USD/кг нетто</text>
      <text x="383.5" y="468.5" fontSize="9" fill="#172554" fontFamily="MRNodePaperMono">{rateLoading ? 'Очікуємо курс…' : metric}</text>
    </g>}
    {FORM_FIELDS.map(([key,,,,,label]) => {
      const bounds=geometry.get(key);
      if (!bounds) return null;
      const [x,y,w,h]=bounds;
      return <g className={styles.field} key={key} tabIndex={0} role="button" aria-pressed={selected===key}
          aria-label={`Графа ${key}: ${label}`} onClick={e=>select(key,e.currentTarget,e.detail>0)}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select(key,e.currentTarget);}}}>
        <title>{`Графа ${key} · ${label}`}</title>
        <rect className={styles.fieldBorder} x={x} y={y} width={w} height={h} />
      </g>;
    })}
  </svg>;
}


function useFontMeasurement() {
  const [measure,setMeasure] = useState<MeasureFace>();
  useEffect(() => {
    if (!document.fonts || typeof HTMLCanvasElement === 'undefined') return;
    let live=true;
    Promise.all(Object.values(FACES).map(({family})=>document.fonts.load(`12px "${family}"`, 'Україна 12345'))).then(() => {
      if (!live) return;
      const canvas=document.createElement('canvas').getContext('2d');
      if (!canvas) return;
      const measureText: MeasureFace = (s,size,family)=>{
        canvas.font=`${size}px "${family}"`;
        return canvas.measureText(s).width;
      };
      setMeasure(()=>measureText);
    }).catch(()=>{ /* Keep the fallback if a preview client disables bundled fonts. */ });
    return ()=>{ live=false; };
  }, []);
  return measure;
}
