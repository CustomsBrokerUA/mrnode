'use client';
import {useRef,useState,type FormEvent} from 'react';
export function RuntimeRestoreVerifyPanel({catalogRevision}:{catalogRevision:number}){
    const running=useRef(false),[busy,setBusy]=useState(false),[result,setResult]=useState<'initial'|'confirmed'|'unconfirmed'|'denied'>('initial');
    async function verify(event:FormEvent<HTMLFormElement>){
        event.preventDefault();if(running.current||result==='confirmed'||result==='unconfirmed')return;
        const form=event.currentTarget,password=new FormData(form).get('password');
        if(typeof password!=='string'||!password)return;
        const field=form.elements.namedItem('password');if(field instanceof HTMLInputElement)field.value='';
        running.current=true;setBusy(true);
        try{
            const response=await fetch('/api/admin/backups/restore/verify',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({catalogRevision,password})});
            if(response.status===403||response.status===429){setResult('denied');return;}
            if(!response.ok){setResult('unconfirmed');return;}
            const data=await response.json();setResult(data.status==='registered'?'confirmed':'unconfirmed');
        }catch{setResult('unconfirmed');}
        finally{running.current=false;setBusy(false);}
    }
    return <section className="space-y-3 rounded-lg border p-4" aria-labelledby="verify-restored-title">
        <h2 id="verify-restored-title" className="text-lg font-semibold">Перевірити відновлену базу</h2>
        <p className="text-sm">Лише після завершення локального майстра. Якщо перевірка пройде, окрема база з’явиться у переліку; робоче підключення не зміниться.</p>
        {result!=='confirmed'&&result!=='unconfirmed'&&<form onSubmit={verify} className="space-y-2">
            <label htmlFor="verify-restored-password" className="block text-sm font-medium">Підтверди пароль MRNode</label>
            <input id="verify-restored-password" name="password" type="password" required disabled={busy} autoComplete="current-password" className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <button type="submit" disabled={busy} className="block min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2 disabled:opacity-60">{busy?'Перевіряємо…':'Перевірити та додати окрему базу'}</button>
        </form>}
        {result==='denied'&&<p role="alert">Пароль або доступ не підтверджено. Якщо забагато спроб, зачекай до 10 хвилин.</p>}
        {result==='unconfirmed'&&<p role="alert">Результат не підтверджено. Перезавантаж сторінку й звір стан перед подальшими діями.</p>}
        {result==='confirmed'&&<p role="status">Окрему відновлену базу підтверджено. Робочу базу не змінено. Онови сторінку, щоб побачити перелік.</p>}
    </section>;
}
