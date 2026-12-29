'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import styles from '../admin-register.module.css';

function waitForReadinessRetry(ms:number,signal:AbortSignal){
    return new Promise<void>(resolve=>{
        const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};
        const timer=setTimeout(finish,ms);
        if(signal.aborted)finish();else signal.addEventListener('abort',finish,{once:true});
    });
}

export function DownloadPanel({modern=false}:{modern?:boolean}={}){
    const [status,setStatus]=useState(''),[error,setError]=useState(false),[preparing,setPreparing]=useState(false),[hydrated,setHydrated]=useState(false);
    const formRef=useRef<HTMLFormElement>(null);
    const lastSubmit=useRef(0),pending=useRef(false),nativeDispatch=useRef(false);
    const abortRef=useRef<AbortController|null>(null);
    useEffect(()=>{
        const form=formRef.current;
        if(!form)return;
        setHydrated(true);
        // The browser has already serialized the request when formdata fires.
        const clear=()=>{
            const field=form.elements.namedItem('password');
            if(field instanceof HTMLInputElement)field.value='';
        };
        form.addEventListener('formdata',clear);
        return ()=>{form.removeEventListener('formdata',clear);abortRef.current?.abort();};
    },[]);
    async function submit(event:FormEvent<HTMLFormElement>){
        if(nativeDispatch.current){
            nativeDispatch.current=false;
            lastSubmit.current=Date.now();
            setStatus('Запит надіслано. Перевір стан у завантаженнях браузера.');
            return;
        }
        event.preventDefault();
        if(pending.current||Date.now()-lastSubmit.current<1000)return;
        const form=event.currentTarget;
        const abort=new AbortController();
        abortRef.current=abort;
        pending.current=true;setPreparing(true);setError(false);
        setStatus('Очікуємо запуск сервісу. Пароль ще не надіслано.');
        const deadline=setTimeout(()=>abort.abort(),90_000);
        let retryDelay=1500;
        try{
            while(!abort.signal.aborted){
                let res:Response|undefined;
                try{
                    res=await fetch('/api/admin/backups/readiness',{
                        method:'GET',cache:'no-store',credentials:'same-origin',redirect:'error',
                        headers:{Accept:'application/json'},signal:abort.signal});
                }catch{ /* waking proxy/network; retry readiness only */ }
                if(res?.status===403||res?.status===404){
                    setError(true);setStatus('Доступ до резервних копій не підтверджено. Повернись в адмінпанель.');
                    return;
                }
                if(res?.ok&&res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='application/json'){
                    const marker=await res.json().catch(()=>null);
                    if(marker&&Object.keys(marker).length===1&&marker.ready===true){
                        if(formRef.current!==form)return;
                        if(abort.signal.aborted)break;
                        if(!form.checkValidity()){
                            setStatus('Сервіс готовий. Введи пароль і повтори збереження.');return;
                        }
                        // One authorized native POST only; never replay a password or failed download.
                        nativeDispatch.current=true;
                        try{form.requestSubmit();}finally{nativeDispatch.current=false;}
                        return;
                    }
                }else{await res?.body?.cancel().catch(()=>{});}
                if(!abort.signal.aborted)await waitForReadinessRetry(retryDelay,abort.signal);
                retryDelay=Math.min(retryDelay*2,8000);
            }
            setError(true);setStatus('Сервіс не підтвердив готовність. Спробуй пізніше; пароль не було надіслано.');
        }catch{
            if(formRef.current===form){setError(true);setStatus('Не вдалося запустити збереження. Перевір завантаження браузера та повтори вручну за потреби.');}
        }finally{
            clearTimeout(deadline);pending.current=false;
            if(abortRef.current===abort)abortRef.current=null;
            if(formRef.current===form)setPreparing(false);
        }
    }
    return <section className={modern?styles.backupsForm:"min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-950 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-50 sm:p-6"} data-register={modern||undefined} aria-labelledby="runtime-download-title">
        <h2 id="runtime-download-title" className="text-lg font-semibold">Зберегти зашифровану копію</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">Копія містить робочу базу та зашифрована твоїм ключем відновлення. Пароль потрібен для підтвердження дії; він не є ключем файла.</p>
        <p className="text-sm">Копію можна перевірити та відновити окремо. Збереження не перемикає робочу базу.</p>
        <p className="text-sm">Завантаженням керує браузер. Можеш перемкнути вкладку, але залиш браузер і цю сторінку відкритими до завершення завантаження.</p>
        <form ref={formRef} method="post" action="/api/admin/backups/download" encType="application/x-www-form-urlencoded" onSubmit={submit} className="space-y-3">
            <label htmlFor="runtime-backup-password" className="block text-sm font-medium">Пароль MRNode</label>
            <input id="runtime-backup-password" name="password" type="password" autoComplete="current-password" required maxLength={72}
                className="min-h-11 w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal/50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"/>
            <button type="submit" disabled={!hydrated||preparing} className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-brand-blue px-4 py-2 font-medium text-white shadow-sm hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal/50 disabled:pointer-events-none disabled:opacity-50 dark:bg-brand-teal dark:hover:bg-cyan-600 sm:w-auto">
                {preparing?'Очікуємо запуск…':'Зберегти зашифровану копію'}
            </button>
        </form>
        {status&&<p role={error?'alert':'status'} className="text-sm">{status}</p>}
    </section>;
}
