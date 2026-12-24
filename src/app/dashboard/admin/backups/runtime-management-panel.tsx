'use client';
import {useState,useRef,type FormEvent} from 'react';
import type {DatabaseCatalog,DatabaseDescriptor} from '@/lib/admin-database-backup/catalog-policy';
type Choice={kind:'make-active-permanent'|'delete';target:DatabaseDescriptor};
export function RuntimeManagementPanel({catalog}:{catalog:DatabaseCatalog}){
    const active=catalog.entries.find(e=>e.id===catalog.activeDatabaseId&&e.state==='active');
    const retired=catalog.entries.filter(e=>e.managed&&e.state==='retired'&&e.retentionHold);
    const unused=catalog.entries.filter(e=>e.managed&&e.id!==catalog.activeDatabaseId&&!e.retentionHold&&(e.state==='restored'||e.state==='retired'));
    const [choice,setChoice]=useState<Choice|null>(null),[busy,setBusy]=useState(false),[locked,setLocked]=useState(false),[status,setStatus]=useState('');
    const running=useRef(false);
    async function submit(event:FormEvent<HTMLFormElement>){
        event.preventDefault();if(!active||!choice||running.current||locked)return;
        const form=event.currentTarget,values=new FormData(form),password=values.get('password'),confirmation=values.get('confirmation');
        if(typeof password!=='string'||!password||confirmation!==choice.target.id)return;
        const field=form.elements.namedItem('password');if(field instanceof HTMLInputElement)field.value='';
        const {target,kind}=choice;
        const command=kind==='delete'?{kind,databaseId:target.id,databaseRevision:target.revision,catalogRevision:catalog.revision,confirmation}:
            {kind,activeDatabaseId:active.id,activeRevision:active.revision,retiredDatabaseId:target.id,retiredRevision:target.revision,catalogRevision:catalog.revision,confirmation};
        running.current=true;setBusy(true);
        try{
            const r=await fetch('/api/admin/backups/manage',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({command,password})});
            const data=await r.json().catch(()=>null);
            if(r.status===200&&data?.status==='promoted'){setLocked(true);setStatus('Поточну базу закріплено як основну. Попередню не видалено. Онови перелік.');return;}
            if(r.status===202&&data?.status==='deletion-started'){setLocked(true);setStatus('Видалення окремої бази розпочато. Чекаємо незалежного підтвердження; робоча база не змінена.');return;}
            if(data?.status==='needs-recovery-point'){setStatus('Спочатку потрібно підтвердити резервну копію робочої бази.');return;}
            if(data?.status==='protected'){setStatus('Ця база захищена від видалення.');return;}
            if(r.status===403||r.status===429){setStatus('Пароль або доступ не підтверджено.');return;}
            setLocked(true);setStatus('Дію не підтверджено. Онови сторінку й звір стан перед повтором.');
        }catch{setLocked(true);setStatus('Дію не підтверджено. Онови сторінку й звір стан перед повтором.');}
        finally{running.current=false;setBusy(false);}
    }
    if(!active||(!retired.length&&!unused.length)||catalog.entries.some(e=>e.state==='deleting'||e.state==='restoring'))return null;
    const choose=(next:Choice)=>{setChoice(next);setStatus('');};
    return <section aria-labelledby="manage-db-title" className="space-y-3 rounded-lg border p-4">
        <h2 id="manage-db-title" className="text-lg font-semibold">Закріплення та видалення баз</h2>
        <p className="text-sm">Робочу базу не можна видалити. Закріплення знімає захист з попередньої бази, але не видаляє її.</p>
        {!locked&&<div className="space-y-2">
            {retired.map(target=><button key={target.id} type="button" disabled={busy} className="block min-h-11 rounded-md border px-3 py-2" onClick={()=>choose({kind:'make-active-permanent',target})}>Зробити {active.label} основною (попередня: {target.label})</button>)}
            {unused.map(target=><button key={target.id} type="button" disabled={busy} className="block min-h-11 rounded-md border border-red-300 px-3 py-2 text-red-700" onClick={()=>choose({kind:'delete',target})}>Видалити {target.label}</button>)}
        </div>}
        {choice&&!locked&&<form key={choice.kind+choice.target.id} onSubmit={submit} className="space-y-2 rounded-md border p-3">
            <p className="font-medium">{choice.kind==='delete'?'Видалити базу: '+choice.target.label:'Робоча: '+active.label+'. Попередня: '+choice.target.label}</p>
            <p className="text-sm">{choice.kind==='delete'?'Видалення незворотне. Перевір, що маєш потрібну резервну копію.':'Попередня база залишиться доступною, але її можна буде видалити окремою дією.'}</p>
            <label className="flex gap-2 items-start"><input type="checkbox" name="confirmation" value={choice.target.id} required disabled={busy}/>Підтверджую цю дію саме для вказаної бази.</label>
            <label htmlFor="manage-db-password" className="block text-sm font-medium">Підтверди пароль MRNode</label>
            <input id="manage-db-password" name="password" type="password" required autoComplete="current-password" disabled={busy} className="min-h-11 w-full max-w-sm rounded-md border px-3 py-2"/>
            <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy} className="min-h-11 rounded-md border px-3 py-2">{busy?'Перевіряємо…':choice.kind==='delete'?'Підтвердити видалення':'Закріпити як основну'}</button>
                <button type="button" disabled={busy} onClick={()=>setChoice(null)} className="min-h-11 rounded-md border px-3 py-2">Скасувати</button></div>
        </form>}
        {status&&<p role="status">{status}</p>}
    </section>;
}
