'use client';

import {useRef,useState,type FormEvent} from 'react';

type Intent={kind:'download';activeDatabaseId:string;catalogRevision:number};
const expectedName='mrnode-backup.mrnode';
type SaveHandle={createWritable():Promise<WritableStream<Uint8Array>>};
type SaveWindow=Window&{showSaveFilePicker?(options:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]}):Promise<SaveHandle>};
const maxBytes=256*1024*1024;

export function RuntimeDownloadPanel({intent}:{intent:Intent}){
    const [busy,setBusy]=useState(false),[status,setStatus]=useState(''),[error,setError]=useState(false);
    const running=useRef(false);
    async function submit(event:FormEvent<HTMLFormElement>){
        event.preventDefault();
        if(running.current)return;
        const form=event.currentTarget,password=new FormData(form).get('password');
        if(typeof password!=='string'||!password)return;
        const field=form.elements.namedItem('password');
        if(field instanceof HTMLInputElement)field.value='';
        running.current=true;setBusy(true);setStatus('');setError(false);
        try{
            // Obtain OS picker during the user's gesture, before awaiting the
            // server. No file is written until the server has prepared the completed archive and confirmed response headers.
            const pick=(window as SaveWindow).showSaveFilePicker;
            let target:SaveHandle|undefined;
            if(pick){
                try{target=await pick.call(window,{suggestedName:expectedName,types:[{description:'Зашифрована копія MRNode',accept:{'application/octet-stream':['.mrnode']}}]});}
                catch(e){if(e instanceof DOMException&&e.name==='AbortError'){setStatus('Збереження скасовано.');return;}throw e;}
            }
            setStatus('Готуємо зашифровану копію. Не закривай сторінку.');
            const res=await fetch('/api/admin/backups/download',{method:'POST',credentials:'same-origin',
                headers:{'Content-Type':'application/json'},body:JSON.stringify({command:intent,password}),cache:'no-store'});
            if(!res.ok){
                setError(true);setStatus(res.status===429?'Забагато спроб. Зачекай до 10 хвилин.':
                    res.status===403?'Не вдалося підтвердити доступ або пароль.':
                    res.status===409?'Стан бази змінився. Перезавантаж сторінку.':
                    'Копію не видано: не вдалося підтвердити робочу базу або сформувати файл.');
                return;
            }
            const length=Number(res.headers.get('Content-Length'));
            if(!res.body||!Number.isSafeInteger(length)||length<=72||length>maxBytes||
                res.headers.get('Content-Type')!=='application/octet-stream'||
                res.headers.get('Content-Disposition')!==`attachment; filename="${expectedName}"`){
                await res.body?.cancel();throw new Error('Unexpected backup');
            }
            let received=0;
            const bounded=new TransformStream<Uint8Array,Uint8Array>({
                transform(chunk,controller){received+=chunk.byteLength;if(received>length)throw new Error('Unexpected backup length');controller.enqueue(chunk);},
                flush(){if(received!==length)throw new Error('Incomplete backup');},
            });
            if(target){
                // File System Access API commits the new file only after the
                // writable closes successfully; pipeTo aborts on truncation.
                const writer=await target.createWritable();
                await res.body.pipeThrough(bounded).pipeTo(writer);
                setStatus('Зашифровану копію збережено.');
            }else{
                // Fallback limited to the audited HTTP response cap.
                const blob=await new Response(res.body.pipeThrough(bounded)).blob();
                const objectUrl=URL.createObjectURL(blob);
                const link=document.createElement('a');link.href=objectUrl;link.download=expectedName;link.click();
                setTimeout(()=>URL.revokeObjectURL(objectUrl),30000);
                setStatus('Файл передано браузеру для збереження. Перевір завантаження.');
            }
        }catch{setError(true);setStatus('Збереження не завершено. Перевір доступне місце та повтори.');}
        finally{running.current=false;setBusy(false);}
    }
    return <section className="space-y-3 rounded-lg border p-4" aria-labelledby="runtime-download-title">
        <h2 id="runtime-download-title" className="text-lg font-semibold">Зберегти зашифровану копію</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">Копія містить робочу базу та зашифрована твоїм ключем відновлення. Пароль потрібен для підтвердження дії; він не є ключем файла.</p>
        <p className="text-sm">Відновлення, перемикання й видалення ще не ввімкнено на цьому екрані.</p>
        <form onSubmit={submit} className="space-y-2">
            <label htmlFor="runtime-backup-password" className="block text-sm font-medium">Пароль MRNode</label>
            <input id="runtime-backup-password" name="password" type="password" autoComplete="current-password" required disabled={busy}
                className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <button type="submit" disabled={busy} className="block min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2 disabled:opacity-60">
                {busy?'Готуємо копію…':'Зберегти зашифровану копію'}
            </button>
        </form>
        {status&&<p role={error?'alert':'status'} className="text-sm">{status}</p>}
    </section>;
}
