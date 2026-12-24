'use client';
import {useState,useRef,type FormEvent} from 'react';
import type {DatabaseCatalog,DatabaseDescriptor} from '@/lib/admin-database-backup/catalog-policy';
export function RuntimeSwitchPanel({catalog}:{catalog:DatabaseCatalog}){
    const active=catalog.entries.find(e=>e.id===catalog.activeDatabaseId);
    const targets=catalog.entries.filter(e=>e.id!==catalog.activeDatabaseId&&e.managed&&(e.state==='restored'||e.state==='retired'));
    const [target,setTarget]=useState<DatabaseDescriptor|null>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[locked,setLocked]=useState(false);
    const running=useRef(false);
    async function submit(event:FormEvent<HTMLFormElement>){
        event.preventDefault();if(!active||!target||running.current||locked)return;
        const form=event.currentTarget,password=new FormData(form).get('password'),confirmation=new FormData(form).get('confirmation');
        if(typeof password!=='string'||!password||confirmation!==target.id)return;
        const field=form.elements.namedItem('password');if(field instanceof HTMLInputElement)field.value='';
        running.current=true;setBusy(true);
        try{
            const response=await fetch('/api/admin/backups/switch',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({password,intent:{fromId:active.id,toId:target.id,toRevision:target.revision,catalogRevision:catalog.revision,confirmation}})});
            const data=await response.json().catch(()=>null);
            if(response.status===202&&data?.status==='accepted'){setLocked(true);setStatus('Перемикання розпочато. Дочекайся підтвердження стану нової бази.');return;}
            if(data?.status==='needs-recovery-point'){setStatus('Спочатку потрібна свіжа перевірена резервна копія чинної бази.');return;}
            if(data?.status==='needs-verified-restore'){setStatus('Потрібна повторна незалежна перевірка цільової бази й доступів.');return;}
            if(response.status===403||response.status===429){setStatus('Пароль або доступ не підтверджено. Якщо забагато спроб, зачекай до 10 хвилин.');return;}
            setLocked(true);setStatus('Стан перемикання не підтверджено. Онови сторінку та звір перелік перед новою дією.');
        }catch{setLocked(true);setStatus('Стан перемикання не підтверджено. Онови сторінку та звір перелік перед новою дією.');}
        finally{running.current=false;setBusy(false);}
    }
    if(!active||!targets.length)return null;
    return <section className="space-y-3 rounded-lg border p-4" aria-labelledby="switch-db-title">
        <h2 id="switch-db-title" className="text-lg font-semibold">Перемкнути робочу базу</h2>
        <p className="text-sm">Зараз робоча: <strong>{active.label}</strong>. Нові записи між базами автоматично не переносяться. Поточну базу не видаляємо.</p>
        {!locked&&<div className="flex flex-wrap gap-2">{targets.map(e=><button key={e.id} type="button" disabled={busy} onClick={()=>{setTarget(e);setStatus('');}} className="min-h-11 rounded-md border px-3 py-2 focus-visible:ring-2">Перемкнутися на {e.label}</button>)}</div>}
        {target&&!locked&&<form onSubmit={submit} className="space-y-2 rounded-md border p-3">
            <p className="font-medium">{active.label} → {target.label}</p>
            <p className="text-sm">Під час перемикання застосунок може бути тимчасово недоступним. Попередня база збережеться.</p>
            <label className="flex gap-2 items-start"><input type="checkbox" name="confirmation" value={target.id} required disabled={busy}/>Підтверджую перемикання саме на цю базу без перенесення нових записів.</label>
            <label htmlFor="switch-db-password" className="block text-sm font-medium">Підтверди пароль MRNode</label>
            <input id="switch-db-password" name="password" type="password" autoComplete="current-password" required disabled={busy} className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy} className="min-h-11 rounded-md border px-3 py-2">{busy?'Перевіряємо…':'Підтвердити перемикання'}</button>
                <button type="button" disabled={busy} onClick={()=>setTarget(null)} className="min-h-11 rounded-md border px-3 py-2">Скасувати</button></div>
        </form>}
        {status&&<p role="status">{status}</p>}
    </section>;
}
