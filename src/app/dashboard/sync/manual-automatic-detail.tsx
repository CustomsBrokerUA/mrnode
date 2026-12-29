'use client';

import { useEffect, useState } from 'react';
import { listMissingAutomaticDetails, queueSingleAutomaticDetail } from '@/actions/manual-background-detail';
import styles from './sync-register.module.css';

type List = NonNullable<Awaited<ReturnType<typeof listMissingAutomaticDetails>>>;
export function ManualAutomaticDetail({ selectedCompanyId, modern = false }: { selectedCompanyId?: string; modern?: boolean } = {}) {
    // Remount the form so a slow search or an old selection cannot survive
    // changing the company. Authorization is still rechecked on the server.
    return <DetailForm key={selectedCompanyId ?? 'active'} selectedCompanyId={selectedCompanyId} modern={modern} />;
}

function DetailForm({ selectedCompanyId, modern }: { selectedCompanyId?: string; modern: boolean }) {
    const [list,setList]=useState<List|null>(null);
    const [choice,setChoice]=useState('');
    const [needle,setNeedle]=useState('');
    const [busy,setBusy]=useState(false);
    const [message,setMessage]=useState('');
    useEffect(()=>{
        let active=true;
        const request = selectedCompanyId ? listMissingAutomaticDetails('', selectedCompanyId) : listMissingAutomaticDetails();
        void request.then(value=>{
            if(active && (!selectedCompanyId || value?.companyId === selectedCompanyId)) setList(value);
        }).catch(()=>{});
        return ()=>{ active=false; };
    },[selectedCompanyId]);
    if (!list) return null;
    async function submit(){
        if(!list || busy || !list.items.some(item=>item.id===choice)) return;
        setBusy(true);
        try {
            const result=selectedCompanyId
                ? await queueSingleAutomaticDetail(selectedCompanyId, choice, 'selected')
                : await queueSingleAutomaticDetail(list.companyId, choice);
            setMessage(result.ok ? (result.status==='already-queued' ? 'Ця МД вже є в черзі.' : 'Додано до фонової черги. Дані ще не отримано.') : result.message);
            if(result.ok) setChoice('');
        } catch { setMessage('Не вдалося додати до черги. Спробуйте пізніше.'); }
        finally { setBusy(false); }
    }
    async function search(){
        if(!list || busy) return;
        setBusy(true); setMessage(''); setChoice('');
        try {
            const refreshed=await (selectedCompanyId ? listMissingAutomaticDetails(needle, selectedCompanyId) : listMissingAutomaticDetails(needle));
            if(!refreshed || refreshed.companyId!==list.companyId) setList(null);
            else setList(refreshed);
        } catch { setMessage('Не вдалося перевірити список. Спробуйте пізніше.'); }
        finally { setBusy(false); }
    }
    return <section className={modern ? styles.detailOperations : "rounded-xl border p-4 space-y-3"} aria-label="Довантажити деталі однієї МД">
        <h2 className="font-semibold">Довантажити деталі однієї МД</h2>
        <p className="text-sm"><strong>Компанія:</strong> {list.companyName}</p>
        {!list.needsToken && <form className="flex flex-wrap items-end gap-2" onSubmit={event=>{event.preventDefault();void search();}}>
            <label className="block text-sm">Точний номер МД
                <input maxLength={128} value={needle} disabled={busy} onChange={event=>setNeedle(event.target.value)}
                    className="block w-full rounded-lg border bg-transparent p-2" />
            </label>
            <button type="submit" disabled={busy} className="min-h-11 rounded-lg border px-3 disabled:opacity-50">Знайти</button>
        </form>}
        {list.needsToken ? <p className="text-sm">Спочатку перевірте доступ компанії до митниці.</p> :
            !list.items.length ? <p className="text-sm">У доступному періоді не знайдено МД, які можна додати до цієї черги.</p> : <>
                <p className="text-sm">Виберіть одну МД без деталей. Це не повна синхронізація.</p>
                <label className="block text-sm">Митна декларація
                    <select aria-label="Митна декларація" className="block w-full rounded-lg border bg-transparent p-3" value={choice}
                        onChange={event=>setChoice(event.target.value)} disabled={busy}>
                        <option value="">Виберіть МД</option>
                        {list.items.map(item=><option key={item.id} value={item.id}>{item.mrn ?? 'МД без номера'}</option>)}
                    </select>
                </label>
                <button type="button" className="min-h-11 rounded-lg border px-3 font-semibold disabled:opacity-50"
                    onClick={()=>void submit()} disabled={busy || !choice}>Додати одну МД до черги</button>
            </>}
        {!!message && <p role="status" className="text-sm">{message}</p>}
    </section>;
}
