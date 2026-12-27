'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';

export function DownloadPanel(){
    const [status,setStatus]=useState('');
    const formRef=useRef<HTMLFormElement>(null);
    const lastSubmit=useRef(0);
    useEffect(()=>{
        const form=formRef.current;
        if(!form)return;
        // The browser has already serialized the request when formdata fires.
        const clear=()=>{
            const field=form.elements.namedItem('password');
            if(field instanceof HTMLInputElement)field.value='';
        };
        form.addEventListener('formdata',clear);
        return ()=>form.removeEventListener('formdata',clear);
    },[]);
    function submit(event:FormEvent<HTMLFormElement>){
        const now=Date.now();
        if(now-lastSubmit.current<1000){event.preventDefault();return;}
        lastSubmit.current=now;
        // Allow the native form submission. No page-owned stream or local file picker.
        setStatus('Запит надіслано. Перевір стан у завантаженнях браузера.');
    }
    return <section className="space-y-3 rounded-lg border p-4" aria-labelledby="runtime-download-title">
        <h2 id="runtime-download-title" className="text-lg font-semibold">Зберегти зашифровану копію</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">Копія містить робочу базу та зашифрована твоїм ключем відновлення. Пароль потрібен для підтвердження дії; він не є ключем файла.</p>
        <p className="text-sm">Копію можна перевірити та відновити окремо. Збереження не перемикає робочу базу.</p>
        <p className="text-sm">Завантаженням керує браузер. Можеш перемкнути вкладку, але залиш браузер і цю сторінку відкритими до завершення завантаження.</p>
        <form ref={formRef} method="post" action="/api/admin/backups/download" encType="application/x-www-form-urlencoded" onSubmit={submit} className="space-y-2">
            <label htmlFor="runtime-backup-password" className="block text-sm font-medium">Пароль MRNode</label>
            <input id="runtime-backup-password" name="password" type="password" autoComplete="current-password" required maxLength={72}
                className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <button type="submit" className="block min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2">
                Зберегти зашифровану копію
            </button>
        </form>
        {status&&<p role="status" className="text-sm">{status}</p>}
    </section>;
}
