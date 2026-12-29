'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { CompanyBackgroundSync } from '@/components/company-background-sync';
import { BACKGROUND_SYNC_UPDATED_EVENT } from '@/components/background-sync-indicator';
import CompanyFilter from '@/components/company-filter';
import { getPilotOverview, getPilotOverviewDeclarations, getPilotOverviewPayments, type ScopedOverviewSnapshot } from '@/actions/pilot-overview';
import { buildOverview, type OverviewPoint, type OverviewPreset, type OverviewRange } from '@/lib/pilot-overview-model';
import { archiveCompanyHref } from '@/lib/archive-company-link';
import { syncCompanyHref } from '@/lib/sync-company-link';
import css from './overview.module.css';
import { overviewChartScale, overviewBarGeometry, type OverviewChartMetric } from './overview-chart-scale';

const fmt = new Intl.NumberFormat('uk-UA');
const uah = new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'UAH', maximumFractionDigits: 2 });
const moneyShort = new Intl.NumberFormat('uk-UA',{ notation: 'compact', maximumFractionDigits: 1 });
const dd = new Intl.DateTimeFormat('uk-UA',{ timeZone:'UTC', day:'numeric', month:'short', year:'numeric' });
const month = new Intl.DateTimeFormat('uk-UA',{ timeZone:'UTC', month:'long', year:'numeric' });
const axisMonth = new Intl.DateTimeFormat('uk-UA',{ timeZone:'UTC', month:'short' });
const shortDay = new Intl.DateTimeFormat('uk-UA',{ timeZone:'UTC', day:'numeric', month:'numeric' });
const pres = [['7d','7 днів'],['30d','30 днів'],['year','Цей рік'],['all','Вся історія']] as const;
const codes:Record<string,string> = {'020':'Ввізне мито','028':'Імпортний ПДВ'};
type Metric=OverviewChartMetric;
type Selected={range:OverviewRange;title:string; note?:string};
type Rows=Awaited<ReturnType<typeof getPilotOverviewDeclarations>>;
type Pay=Awaited<ReturnType<typeof getPilotOverviewPayments>>;
const day=(x:string)=>new Date(x+'T00:00:00Z');
const dateLabel=(x:string)=>dd.format(day(x));
const rangeLabel=(r:OverviewRange)=>r.from===r.to?dateLabel(r.from):dateLabel(r.from)+' – '+dateLabel(r.to);
const pointLabel=(p:OverviewPoint,monthly:boolean)=>monthly?month.format(day(p.from)):dateLabel(p.from);
function CompactAmount({value}:{value:number}) {
    const parts=moneyShort.formatToParts(value);
    const compactIndex=parts.findIndex(part=>part.type==='compact');
    const number=(compactIndex<0?parts:parts.slice(0,compactIndex)).map(part=>part.value).join('').trimEnd();
    const unit=compactIndex<0?'грн':parts.slice(compactIndex).map(part=>part.value).join('').trim()+' грн';
    return <>{number}<span className={css.amountUnit}> {unit}</span></>;
}

const selectionKey = (ids: string[]) => JSON.stringify([...ids].sort());

function CompletionNotice({ counts, completionDates, companyId }: {
    counts: NonNullable<ScopedOverviewSnapshot['completionNotice']>; completionDates: boolean; companyId?: string;
}) {
    if (!counts.missingDetail && !counts.storedDetail && !counts.uncertain) return null;
    return <aside className={css.notice} role="status" aria-label="Перевірка даних оформлення">
        <strong>Що потрібно перевірити в оформлених МД</strong>
        <p>Це кількість за всю історію вибраних компаній, а не за вибраний період.</p>
        {counts.missingDetail > 0 && <>
            <p>Немає завантажених деталей: {fmt.format(counts.missingDetail)}.</p>
            <p>У розділі «Синхронізація» відкрий потрібну компанію. Якщо доступний блок «Довантажити деталі однієї МД», знайди потрібну декларацію й додай її до черги.</p>
            {companyId && <Link className={css.outline} href={syncCompanyHref(companyId)}>Синхронізація цієї компанії</Link>}
        </>}
        {counts.storedDetail > 0 && <p>Деталі збережено, але дата оформлення для звіту не підтверджена: {fmt.format(counts.storedDetail)}. Повторно завантажувати деталі для цих МД не потрібно.</p>}
        {counts.uncertain > 0 && <p>Не вдалося однозначно визначити, чи є деталі: {fmt.format(counts.uncertain)}. Такі записи потребують окремої перевірки. Не став їх у чергу лише через це повідомлення.</p>}
        <p>{completionDates ? 'Ці МД не включено до підсумків за датою оформлення.' : 'Це попередження не змінює дати й суми поточного огляду.'}</p>
    </aside>;
}

export default function PilotOverview({snapshot}:{snapshot:ScopedOverviewSnapshot}) {
    const [current,setCurrent]=useState<ScopedOverviewSnapshot | null>(snapshot.companyIds.length ? snapshot : null);
    const [loading,setLoading]=useState(false);
    const [hasMultipleCompanies, setHasMultipleCompanies] = useState(snapshot.hasMultipleCompanies);
    const [scopeReady, setScopeReady] = useState(!snapshot.canSelectCompanies);
    const request=useRef(0);
    const requested=useRef(selectionKey(snapshot.companyIds));

    useEffect(() => {
        if (!scopeReady || current?.companyIds.length !== 1) return;
        let active = true;
        const companyIds = current.companyIds;
        const refresh = () => {
            const seq = ++request.current;
            const key = selectionKey(companyIds);
            void getPilotOverview(companyIds, snapshot.contextId).then(value => {
                if (active && seq === request.current && requested.current === key) {
                    setCurrent(value?.contextId === snapshot.contextId && selectionKey(value.companyIds) === key ? value : null);
                }
            }).catch(() => {});
        };
        window.addEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
        return () => {
            active = false;
            window.removeEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
        };
    }, [current, scopeReady, snapshot.contextId]);

    function changeCompanies(ids: string[]) {
        setScopeReady(true);
        const key=selectionKey(ids);
        if(key===requested.current) return;
        requested.current=key;
        const seq=++request.current;
        setCurrent(null);
        setLoading(ids.length > 0);
        if (!ids.length) return;
        getPilotOverview(ids,snapshot.contextId).then(value=>{
            if(seq===request.current)setCurrent(value?.contextId===snapshot.contextId && selectionKey(value.companyIds)===key ? value : null);
        }).catch(()=>{
            if(seq===request.current)setCurrent(null);
        }).finally(()=>{
            if(seq===request.current)setLoading(false);
        });
    }

    const undatedCompleted = current?.undatedCompleted ?? 0;
    return <div className={css.root}>
        <header className={css.intro}>
            <div>
                <p className={css.kicker}>Митна аналітика</p><h1>Огляд і звіти</h1>
                <p className={css.muted}>{(current ?? snapshot).completionDates
                    ? 'Дата в огляді — день завершення митного оформлення за даними митниці (за Києвом).'
                    : 'Дата в огляді — дата реєстрації МД. Якщо її немає, використовуємо збережену дату декларації.'}</p>
                {current?.completionDates && !current.completionNotice && undatedCompleted > 0 &&
                    <p role="status" className={css.muted}>МД зі статусом «Оформлена» без підтвердженої дати оформлення: {fmt.format(undatedCompleted)}. Не включено до підсумків за період.</p>}
                {current && <p className={css.muted}>Компанії в огляді: {current.companies.map(company=>company.name).join(', ')}.</p>}
            </div>
            {snapshot.canSelectCompanies && <div className={css.headActions}>
                {hasMultipleCompanies && <p className={css.scopeLabel}>Компанії для огляду</p>}
                <CompanyFilter onFilterChange={changeCompanies} activeCompanyId="" independentSelection
                    onCompaniesLoaded={companies => setHasMultipleCompanies(companies.length > 1)}
                    enableMobileSheet waitForCompanyList storageKey={`dashboardOverviewCompanyFilter:${snapshot.contextId}`} />
            </div>}
        </header>
        {scopeReady && current && <CompanyBackgroundSync companyIds={current.companyIds} companyName={current.companies[0]?.name} />}
        {current?.completionNotice && <CompletionNotice counts={current.completionNotice} completionDates={current.completionDates === true} companyId={current.companyIds.length === 1 ? current.companyIds[0] : undefined} />}
        {loading ? <p role="status">Завантаження огляду для вибраних компаній…</p> :
            current ? <OverviewContent key={selectionKey(current.companyIds)} snapshot={current}/> :
            requested.current === selectionKey([]) ? (hasMultipleCompanies ?
                <p role="status">Оберіть компанії, щоб переглянути звіт.</p> :
                <p>Немає доступних компаній. <Link className={css.outline} href="/dashboard/companies">Мої компанії</Link></p>) :
                <p role="alert">Не вдалося відкрити огляд вибраних компаній. Вибери компанії ще раз або онови сторінку.</p>}
    </div>;
}

function OverviewContent({snapshot}:{snapshot:ScopedOverviewSnapshot}) {
    const [preset,setPreset]=useState<OverviewPreset>('all');
    const [view,setView]=useState<'overview'|'finance'>('overview');
    const [metric,setMetric]=useState<Metric>('count');
    const [selected,setSelected]=useState<Selected|null>(null);
    const [page,setPage]=useState(0);
    const [rows,setRows]=useState<Rows>(null);
    const [rowsLoading,setRowsLoading]=useState(false);
    const [pay,setPay]=useState<{key:string;data:Pay}|null>(null);
    const [payLoading,setPayLoading]=useState(false);
    const paySequence=useRef(0);
    const dialog=useRef<HTMLDialogElement>(null);
    const drawerHeading=useRef<HTMLHeadingElement>(null);
    const returnFocus=useRef<HTMLElement|null>(null);
    const model=useMemo(()=>buildOverview(snapshot,preset),[snapshot,preset]);
    const rangeKey=model.range.from+'_'+model.range.to;
    const payment=pay?.key===rangeKey?pay.data:null;
    const amounts=payment?.ok?payment.values.reduce((n,v)=>n+v.cents,0)/100:null;
    const metrics=[['count','Кількість МД'],['customs','Митна вартість'],['payments','Платежі']] as const;
    const importExport=model.totals.imports+model.totals.exports;

    useEffect(()=>{
        if(!selected)return;
        let ignore=false;
        setRowsLoading(true);
        setRows(null);
        getPilotOverviewDeclarations(selected.range,page,snapshot.contextId,snapshot.companyIds).then(data=>{if(!ignore)setRows(data);})
            .catch(()=>{if(!ignore)setRows(null);}).finally(()=>{if(!ignore)setRowsLoading(false);});
        return ()=>{ignore=true;};
    },[selected,page,snapshot.contextId,snapshot.companyIds]);
    useEffect(()=>{
        if(selected && dialog.current && !dialog.current.open){
            dialog.current.showModal();
            drawerHeading.current?.focus({preventScroll:true});
        }
    },[selected]);

    function open(range:OverviewRange,title:string,note?:string){
        returnFocus.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
        setPage(0);setRows(null);setRowsLoading(true);setSelected({range,title,note});
    }
    function close(){
        setSelected(null);setRows(null);
        returnFocus.current?.focus({preventScroll:true});
    }
    function selectPreset(next:OverviewPreset){
        if(next===preset)return;
        paySequence.current++;
        setPayLoading(false);setPreset(next);
        if(metric==='payments')setMetric('count');
    }
    function loadPayments(changeMetric=false){
        if(payment?.ok){if(changeMetric)setMetric('payments');return;}
        if(payLoading)return;
        const seq=++paySequence.current;
        setPayLoading(true);
        getPilotOverviewPayments(model.range,snapshot.contextId,snapshot.companyIds).then(data=>{
            if(seq===paySequence.current){setPay({key:rangeKey,data});if(data.ok&&changeMetric)setMetric('payments');}
        }).catch(()=>{
            if(seq===paySequence.current)setPay({key:rangeKey,data:{ok:false,reason:'unavailable'}});
        }).finally(()=>{if(seq===paySequence.current)setPayLoading(false);});
    }
    function asCsv(){
        if(!payment?.ok || !payment.values.length)return;
        const body=['Початок;Кінець;Код;Спосіб розрахунку;Сума за МД (грн)',
            ...payment.values.map(v=>`${model.range.from};${model.range.to};Код ${v.code};01;${(v.cents/100).toFixed(2).replace('.',',')}`),
        ];
        if(payment.incomplete)body.push(`Підсумок неповний: ${payment.incomplete} МД потребують звірки`);
        if(model.unknown)body.push(snapshot.completionDates ? 'Повноту даних за датою оформлення не підтверджено' : 'Не всі календарні дати підтверджено синхронізацією');
        const file=URL.createObjectURL(new Blob(['\ufeff'+body.join('\r\n')],{type:'text/csv;charset=utf-8'}));
        const a=document.createElement('a');a.href=file;a.download='MRNode-платежі-'+rangeKey+'.csv';a.click();
        setTimeout(()=>URL.revokeObjectURL(file),3000);
    }
    const paymentDayMap=useMemo(()=>new Map(payment?.ok?payment.days.map(d=>[d.day,d] as const):[]),[payment]);
    const points=model.points.map(p=>{
        const knownCoverage=p.checkedDays===p.totalDays;
        const moneyRows=[...paymentDayMap.values()].filter(d=>d.day>=p.from&&d.day<=p.to);
        const paymentValue=moneyRows.reduce((n,d)=>n+d.cents,0)/100;
        const incomplete=metric==='payments'?moneyRows.some(r=>!r.complete):
            metric==='customs'&&p.customsKnown<p.count;
        const noValue=metric==='customs'?(p.count>0 && p.customsKnown===0):
            metric==='payments'?(p.count>0 && (!moneyRows.length || (paymentValue===0 && moneyRows.some(r=>!r.complete)))):false;
        const value=metric==='count'?p.count:metric==='customs'?p.customs:paymentValue;
        const missing=noValue||(!p.count&&!knownCoverage);
        const label=pointLabel(p,model.monthly);
        const note=[
            missing ? 'Недостатньо даних' : '',
            !knownCoverage ? 'Повноту даних не підтверджено' : '',
            p.partial ? 'Показано частину місяця' : '',
            incomplete && !missing ? 'Не всі МД мають дані для підсумку' : '',
        ].filter(Boolean).join(' · ');
        return {p,value,missing,label,note,unverified:!knownCoverage && !snapshot.completionDates};
    });
    const {maximum,axis,withNegative}=overviewChartScale(points.map(p=>p.value),metric);
    const unit=metric==='count'?1:maximum>=1e6?1e6:maximum>=1e3?1e3:1;
    const axisLabel=metric==='count'?'':unit===1e6?' · млн грн':unit===1000?' · тис. грн':' · грн';
    const valLabel=(v:number)=>metric==='count'?fmt.format(v)+' МД':uah.format(v);
    const axisLabelFmt=new Intl.NumberFormat('uk-UA',{maximumFractionDigits:metric==='count'?0:2});
    const showBarLabels=metric==='count' && points.length<=12;
    const spansYears=model.range.from.slice(0,4)!==model.range.to.slice(0,4);
    const desktopTickStride=Math.max(1,Math.ceil(points.length/12));
    const mobileTickStride=desktopTickStride*Math.max(1,Math.ceil(points.length/(desktopTickStride*4)));
    const graphTitle=metric==='count'?'Динаміка декларацій':metric==='customs'?'Динаміка митної вартості':'Динаміка митних платежів';
    const unknownPayment=payment?.ok&&payment.incomplete>0;

    return <div className={css.root}>
        <div className={css.toolbar}>
            <div className={css.viewTabs} role="group" aria-label="Розділ">
                <button type="button" aria-pressed={view==='overview'} onClick={()=>setView('overview')}>Огляд</button>
                <button type="button" aria-pressed={view==='finance'} onClick={()=>setView('finance')}>Фінансова звірка</button>
            </div>
            <div className={css.segment} role="group" aria-label="Період">{pres.map(([k,l])=><button type="button" key={k} aria-pressed={k===preset} onClick={()=>selectPreset(k)}>{l}</button>)}</div>
        </div>
        <section className={css.totals} aria-label="Підсумки за вибраний період">
            <article className={`${css.card} ${css.keyMetric}`}><p>Оформлені МД</p><strong>{model.totals.count||!model.unknown?fmt.format(model.totals.count):'—'}</strong><small>{fmt.format(model.totals.imports)} імпорт · {fmt.format(model.totals.exports)} експорт{importExport<model.totals.count?` · ${fmt.format(model.totals.count-importExport)} інші`:''}</small></article>
            <article className={css.card}><p>Митна вартість</p><strong>{model.totals.customsKnown?<CompactAmount value={model.totals.customs}/>: '—'}</strong><small>{model.totals.customsKnown<model.totals.count?`За наявними МД · ${fmt.format(model.totals.customsKnown)} з ${fmt.format(model.totals.count)}`:'За наявними МД'}</small></article>
            <article className={css.card}><p>Митні платежі</p><strong>{amounts!==null&&payment?.ok&&(payment.scanned>payment.incomplete || payment.values.length)?<CompactAmount value={amounts}/>: '—'}</strong><small>{payment?.ok?'За даними МД · спосіб 01':<button className={css.textButton} type="button" disabled={payLoading} onClick={()=>{setView('finance');loadPayments();}}>{payLoading?'Рахую…':'Порахувати платежі'}</button>}</small></article>
        </section>
        {view==='overview' ? <>
            <section className={`${css.card} ${css.chart}`} aria-label="Графік оформлень">
                <div className={css.cardHead}><div><p className={css.kicker}>Оформлення в часі</p><h2>{graphTitle}</h2><p className={css.muted}>{rangeLabel(model.range)} · {model.monthly?'по місяцях':'по днях'}{axisLabel}</p></div>
                    <div className={css.segment} role="group" aria-label="Показник">{metrics.map(([k,l])=><button key={k} type="button" aria-pressed={k===metric} disabled={k==='payments'&&payLoading} onClick={()=>k==='payments'?loadPayments(true):setMetric(k)}>{k==='payments'&&payLoading?'Рахую…':l}</button>)}</div>
                </div>
                {snapshot.completionDates && <p className={css.muted}>Показано наявні МД за датою оформлення. Повноту даних за цією датою не підтверджено.</p>}
                {payment&&!payment.ok&&<p role="status" className={css.notice}>{payment.reason==='narrow'?'Для платежів вибери коротший період.':'Платежі наразі не вдалося завантажити.'}</p>}
                <div className={css.chartLayout}>
                    <div className={css.axis} aria-hidden="true">{axis.map((y,i)=><span key={i} style={{top:`${i*25}%`}}>{axisLabelFmt.format(y/unit)}</span>)}</div>
                    <div className={css.plotWrap}>
                        <div className={css.plot} style={{gridTemplateColumns:`repeat(${points.length}, minmax(0,1fr))`}} role="group" aria-label={graphTitle}>
                            {points.map(({p,value,missing,label,note,unverified})=>{
                                const {ratio,bottom,baseline}=overviewBarGeometry(value,maximum,withNegative);
                                const hint=missing?note:`${valLabel(value)}${note?' · '+note:''}`;
                                return <button key={p.from} type="button" aria-label={`${label}: ${hint}`} title={`${label}: ${hint}`}
                                    className={`${css.bar} ${missing?css.gap:p.partial?css.partial:unverified?css.unverified:''}`}
                                    onClick={()=>open(p,label,note)}>
                                    {missing ? <i aria-hidden="true" data-chart-state="missing" className={css.missingMarker} style={{bottom:`${baseline}%`}}/>
                                        : value===0 ? <i aria-hidden="true" data-chart-state="zero" className={css.zeroMarker} style={{bottom:`${baseline}%`}}/>
                                        : <i aria-hidden="true" data-chart-state="value" className={css.valueBar} style={{height:`${ratio}%`,bottom:`${bottom}%`}}/>}
                                    {showBarLabels && <span className={css.barLabel} aria-hidden="true" style={{bottom:missing?`calc(${baseline}% + 14px)`:`calc(${bottom+ratio}% + 3px)`}}>{missing?'—':fmt.format(value)}</span>}
                                </button>;
                            })}
                        </div>
                        <div className={css.ticks} aria-hidden="true" style={{gridTemplateColumns:`repeat(${points.length}, minmax(0,1fr))`}}>
                            {points.map(({p},i)=>{
                                const last=i===points.length-1;
                                const show=model.monthly?(i%desktopTickStride===0 || (last&&i%desktopTickStride>=Math.ceil(desktopTickStride/2))):(i%5===0||points.length===7);
                                const highlight=model.monthly?(i%mobileTickStride===0 || (last&&i%mobileTickStride>=Math.ceil(mobileTickStride/2))):i%5===0||points.length===7;
                                const monthlyLabel=axisMonth.format(day(p.from))+(spansYears?' '+p.from.slice(2,4):'');
                                return <span key={p.from} data-highlight={highlight}>
                                    {show||highlight?(model.monthly?monthlyLabel:shortDay.format(day(p.from))):''}
                                </span>;
                            })}
                        </div>
                    </div>
                </div>
                <div className={css.foot}><div className={css.legend}><span><i/> Є дані</span><span><i className={css.gap}/> Недостатньо даних</span>{model.monthly && <span><i className={css.partial}/> Частина місяця</span>}{!snapshot.completionDates && model.unknown > 0 && <span><i className={css.unverified}/> Дані не повністю звірено</span>}</div>
                    <label>Відкрити період
                        <select value="" onChange={e=>{
                            if(!e.target.value)return;
                            const q=points[Number(e.target.value)];
                            if(q)open(q.p,q.label,q.note);
                        }}><option value="">Обери {model.monthly?'місяць':'дату'}</option>{points.map(({p,label},i)=><option value={i} key={p.from}>{label}</option>)}</select>
                    </label>
                </div>
            </section>
            <div className={css.bottom}>
                <section className={css.card}><p className={css.kicker}>Для щоденної роботи</p><h2>Оформлені декларації</h2><p className={css.muted}>Список за період використовує ті самі дати, що й графік. В архіві діють окремі фільтри.</p><div className={css.buttons}><button className={css.primary} type="button" onClick={()=>open(model.range,'Декларації за період')}>Список за період</button><Link className={css.outline} href={snapshot.canSelectCompanies ? archiveCompanyHref(snapshot.companyIds) : "/dashboard/archive"}>Весь архів</Link></div></section>
                <section className={css.card}><p className={css.kicker}>Якість даних</p><h2>Покриття історії</h2><p className={css.muted}>{snapshot.completionDates ? 'Перевірка надходження декларацій не підтверджує повноту даних за датою оформлення. Відсутність записів не означає 0 оформлень.' : model.unknown?model.unknown+' з '+model.points.length+(model.monthly?' міс.':' дн.')+' ще не повністю звірено. Відсутність даних не означає 0 оформлень.':'Дати вибраного періоду звірено.'}</p>{snapshot.lastCheckedAt&&<p className={css.muted}>{snapshot.completionDates ? 'Остання перевірка списку МД:' : 'Остання успішна перевірка:'} {new Intl.DateTimeFormat('uk-UA',{ timeZone:'Europe/Kyiv',dateStyle:'short',timeStyle:'short' }).format(new Date(snapshot.lastCheckedAt))}.</p>}</section>
            </div>
        </>:<section className={css.card} aria-label="Фінансова звірка">
            <div className={css.cardHead}><div><p className={css.kicker}>Для звірки</p><h2>Митні платежі</h2><p className={css.muted}>{rangeLabel(model.range)} · суми з оформлених МД, спосіб розрахунку 01.</p></div></div>
            {payLoading ? <p role="status">Рахую суми з декларацій…</p>:!payment?.ok?
                <div className={css.buttons}>{payment&&!payment.ok&&<p role="status" className={css.notice}>{payment.reason==='narrow'?'Вибери коротший період для розрахунку.':'Поки не вдалося завантажити платежі.'}</p>}<button type="button" className={css.primary} onClick={()=>loadPayments()}>Порахувати платежі</button></div>:
                <>
                    {(unknownPayment||model.unknown>0)?<p role="status" className={css.notice}>{unknownPayment?`Не всі дані про платежі підтверджені: ${fmt.format(payment.incomplete)} з ${fmt.format(payment.scanned)} МД потребують звірки. `:''}{model.unknown>0 ? (snapshot.completionDates ? 'Повноту даних за датою оформлення не підтверджено.' : 'У періоді є дати, які ще не звірено.') : ' '}</p>:null}
                    {payment.values.length? <div className={css.fees}>{payment.values.map(({code,cents})=><div key={code}><span>{codes[code]?`${codes[code]} · ${code}`:`Код ${code}`}</span><strong>{uah.format(cents/100)}</strong></div>)}<div><strong>Разом за наявними даними</strong><strong>{uah.format(amounts??0)}</strong></div></div>:<p className={css.muted}>{unknownPayment?'Немає підтверджених сум для відображення.':'У наявних МД за цей період немає рядків зі способом 01.'}</p>}
                    <div className={css.buttons}><button type="button" className={css.primary} onClick={()=>open(model.range,'Декларації для звірки')}>Переглянути МД за період</button><button type="button" className={css.outline} onClick={asCsv} disabled={!payment.values.length}>Завантажити підсумок CSV</button></div>
                </>
            }
        </section>}
        <dialog ref={dialog} onClose={close} className={css.drawer} aria-labelledby="overview-drawer-title">
            {selected&&<><header className={css.drawerHead}><div><p className={css.kicker}>Митні декларації</p><h2 id="overview-drawer-title" tabIndex={-1} ref={drawerHeading}>{selected.title}</h2><p className={css.muted}>{rangeLabel(selected.range)}</p></div><button type="button" aria-label="Закрити список МД" className={css.outline} onClick={()=>dialog.current?.close()}><X size={19}/></button></header>
                <div className={css.drawerBody} aria-busy={rowsLoading}>
                    {selected.note&&<p className={css.notice}>{selected.note}. Показано наявні МД.</p>}
                    {rowsLoading?<p role="status">Завантаження декларацій…</p>:!rows?<p role="status">Не вдалося відкрити список. Спробуй ще раз.</p>:!rows.rows.length?<p className={css.muted}>{selected.note?'В архіві за ці дати немає завантажених МД.':'За ці дати немає оформлених МД.'}</p>:
                        rows.rows.map(r=><div className={css.entry} key={r.id}><div><strong>{r.number??'Без номера МД'}</strong><small>{dateLabel(r.day)}{r.type?` · ${r.type}`:''}{r.customs!==null?` · ${uah.format(r.customs)}`:''}</small></div><Link className={css.outline} href={`/dashboard/archive/${encodeURIComponent(r.id)}`}>Деталі</Link></div>)}
                </div>
                {rows&&<footer className={css.drawerFoot}><span role="status">{rows.total?`${fmt.format(page*rows.pageSize+1)}–${fmt.format(Math.min((page+1)*rows.pageSize,rows.total))} із ${fmt.format(rows.total)} МД`:'Немає записів'}</span><div className={css.buttons}><button type="button" className={css.outline} disabled={page===0 || rowsLoading} onClick={()=>setPage(p=>Math.max(0,p-1))}>Назад</button><button type="button" className={css.outline} disabled={rowsLoading||(page+1)*rows.pageSize>=rows.total} onClick={()=>setPage(p=>p+1)}>Далі</button></div></footer>}
            </>}
        </dialog>
    </div>;
}
