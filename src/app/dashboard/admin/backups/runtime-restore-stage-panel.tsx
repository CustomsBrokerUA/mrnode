'use client';

import {type FormEvent,useRef,useState} from 'react';
const maxBytes=256*1024*1024;
const planFilename='mrnode-restore-plan.json';
type PlanSaveHandle={createWritable():Promise<WritableStream<Uint8Array>>};
type PlanSaveWindow=Window&{showSaveFilePicker?(options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]}):Promise<PlanSaveHandle>};

export function RuntimeRestoreStagePanel({catalogRevision,prepareEnabled=false}:{catalogRevision:number;prepareEnabled?:boolean}){
    const running=useRef(false);
    const [busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState(false);
    const [verified,setVerified]=useState(false);
    const [receiptId,setReceiptId]=useState<string|null>(null),[planReady,setPlanReady]=useState(false),[planUncertain,setPlanUncertain]=useState(false);
    async function submit(event:FormEvent<HTMLFormElement>){
        event.preventDefault();
        if(running.current||verified)return;
        const form=event.currentTarget,password=new FormData(form).get('password');
        const picker=form.elements.namedItem('backup-file');
        const file=picker instanceof HTMLInputElement?picker.files?.[0]:undefined;
        if(!(file instanceof File)||file.size<=72||file.size>maxBytes){setError(true);setStatus('Вибери зашифровану копію до 256 МіБ.');return;}
        if(typeof password!=='string'||!password)return;
        const field=form.elements.namedItem('password');if(field instanceof HTMLInputElement)field.value='';
        running.current=true;setBusy(true);setError(false);setStatus('Підтверджуємо доступ…');
        try{
            const auth=await fetch('/api/admin/backups/restore/authorize',{method:'POST',credentials:'same-origin',cache:'no-store',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({catalogRevision,password})});
            if(!auth.ok){setError(true);setStatus(auth.status===429?'Забагато спроб. Зачекай до 10 хвилин.':
                auth.status===403?'Не вдалося підтвердити пароль або доступ.':'Не вдалося почати перевірку. Можливо, інша копія вже очікує.');return;}
            const grant=await auth.json();
            if(typeof grant.ticket!=='string'||!/^[a-f0-9]{64}$/.test(grant.ticket)||
                typeof grant.receiptId!=='string')throw new Error('Invalid grant');
            setStatus('Передаємо зашифровану копію на незалежну перевірку. Не закривай сторінку.');
            const response=await fetch('/api/admin/backups/restore/stage',{method:'POST',credentials:'same-origin',cache:'no-store',
                headers:{Authorization:'Bearer '+grant.ticket,'Content-Type':'application/octet-stream'},body:file});
            if(!response.ok){setError(true);setStatus('Файл не підтверджено. Робочу базу не змінено. Якщо потрібно, повтори після завершення строку попереднього дозволу.');return;}
            const receipt=await response.json();
            if(receipt.status!=='verified'||receipt.receiptId!==grant.receiptId)throw new Error('Invalid receipt');
            setVerified(true);setReceiptId(receipt.receiptId);setStatus('Зашифрований файл і підпис перевірено. Робочу базу не змінено; відновлення не запускали.');
        }catch{setError(true);setStatus('Перевірку не завершено. Робочу базу не змінено.');}
        finally{running.current=false;setBusy(false);}
    }
    async function prepare(event:FormEvent<HTMLFormElement>){
        event.preventDefault();
        if(!prepareEnabled||!receiptId||running.current||planReady||planUncertain)return;
        const form=event.currentTarget,password=new FormData(form).get('prepare-password');
        if(typeof password!=='string'||!password)return;
        const field=form.elements.namedItem('prepare-password');if(field instanceof HTMLInputElement)field.value='';
        running.current=true;setBusy(true);setError(false);setStatus('Вибери захищену локальну папку для плану.');
        let attempted=false;
        try{
            // The plan contains temporary destination credentials. Unlike the
            // encrypted archive, never send this to the browser's default Downloads.
            // Choose destination before the server creates/provisions anything.
            const pick=(window as PlanSaveWindow).showSaveFilePicker;
            if(!pick){setError(true);setStatus('Для плану потрібен Chrome або Edge на комп’ютері з вибором місця збереження. Базу не створювали.');return;}
            let target:PlanSaveHandle;
            try{target=await pick.call(window,{suggestedName:planFilename,types:[{description:'Приватний план відновлення MRNode',accept:{'application/json':['.json']}}]});}
            catch(e){if(e instanceof DOMException&&e.name==='AbortError'){setStatus('Збереження плану скасовано. Базу не створювали.');return;}throw e;}
            setStatus('Готуємо окрему базу й тимчасовий план. Не закривай сторінку.');attempted=true;
            const response=await fetch('/api/admin/backups/restore/prepare',{method:'POST',credentials:'same-origin',cache:'no-store',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({receiptId,catalogRevision,password})});
            if(!response.ok){if(response.status!==403&&response.status!==429)setPlanUncertain(true);setError(true);setStatus(response.status===403?'Не вдалося підтвердити пароль або доступ.':
                response.status===429?'Забагато спроб. Зачекай до 10 хвилин.':
                'План не підтверджено. Не запускай повторне відновлення, доки не звірено стан окремої бази.');return;}
            if(!response.body||response.headers.get('Content-Type')!=='application/json'||response.headers.get('Content-Disposition')!==`attachment; filename="${planFilename}"`){await response.body?.cancel();throw new Error('Invalid plan');}
            let received=0;
            const bounded=new TransformStream<Uint8Array,Uint8Array>({
                transform(chunk,controller){received+=chunk.byteLength;if(received>8192)throw new Error('Plan too large');controller.enqueue(chunk);},
                flush(){if(received===0)throw new Error('Empty plan');},
            });
            const writer=await target.createWritable();await response.body.pipeThrough(bounded).pipeTo(writer);setPlanReady(true);
            setStatus('Тимчасовий план збережено у вибраний файл. Використай локальний майстер разом з твоєю копією й ключем. Майстер перевірить доступ до файлів. Робоча база не змінена.');
        }catch{if(attempted)setPlanUncertain(true);setError(true);setStatus(attempted?'Не вдалося зберегти план. Не повторюй, доки не звірено стан відновлення.':'Не вдалося вибрати локальний файл. Базу не створювали.');}
        finally{running.current=false;setBusy(false);}
    }
    return <section className="space-y-3 rounded-lg border p-4" aria-labelledby="runtime-stage-title">
        <h2 id="runtime-stage-title" className="text-lg font-semibold">Перевірити файл копії</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">На цьому кроці перевіряємо підпис і зашифрований файл. Ключ відновлення завантажувати не потрібно. Робоча база не змінюється.</p>
        <form onSubmit={submit} className="space-y-2">
            <label htmlFor="runtime-stage-file" className="block text-sm font-medium">Файл зашифрованої копії</label>
            <input id="runtime-stage-file" name="backup-file" type="file" accept=".mrnode" disabled={busy||verified} required className="block w-full max-w-sm"/>
            <label htmlFor="runtime-stage-password" className="block text-sm font-medium">Пароль MRNode</label>
            <input id="runtime-stage-password" name="password" type="password" autoComplete="current-password" disabled={busy||verified} required className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <button type="submit" disabled={busy||verified} className="block min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2 disabled:opacity-60">
                {busy?'Перевіряємо…':'Перевірити файл копії'}
            </button>
        </form>
        {prepareEnabled&&verified&&!planReady&&!planUncertain&&<form onSubmit={prepare} className="space-y-2 rounded-md border p-3">
            <p className="font-medium">Підготувати відновлення в окрему базу</p>
            <p className="text-sm">Це створить або підготує окрему базу за перевіреною копією. Робоче підключення не зміниться. Ключ відновлення залишається на твоєму комп’ютері.</p>
            <p className="text-sm">План містить тимчасові реквізити доступу. Спершу підготуй захищену локальну папку майстром MRNode, потім вибери її у вікні збереження. Не завантажуй ключ у вебзастосунок.</p>
            <label htmlFor="runtime-plan-password" className="block text-sm font-medium">Підтверди пароль MRNode</label>
            <input id="runtime-plan-password" name="prepare-password" type="password" required autoComplete="current-password" disabled={busy} className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <button type="submit" disabled={busy} className="block min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2 disabled:opacity-60">Підготувати план відновлення</button>
        </form>}
        {status&&<p role={error?'alert':'status'} className="text-sm">{status}</p>}
    </section>;
}
