'use client';
import {useState,useRef,useEffect,type FormEvent} from 'react';
import {ArrowRightLeft, Database, FileCheck2, LockKeyhole, ShieldCheck, Trash2, RefreshCw} from 'lucide-react';
import {Button,Card,Input,cn} from '@/components/ui';
import styles from '../admin-register.module.css';
import type {DatabaseCatalog,DatabaseDescriptor} from '@/lib/database-management/catalog-policy';
import {DownloadPanel} from './download-panel';
import {verifyBrowserBackup,MAX_BROWSER_BACKUP_BYTES,type BrowserBackupProof} from '@/lib/simple-database-backup/browser-envelope';
type Catalog=DatabaseCatalog&{primaryDatabaseId:string;busyOperation:boolean;recoveryVerifiedAt:number|null};
type Choice={kind:'restore'|'verify'}|{kind:'switch'|'promote'|'delete';target:DatabaseDescriptor};
const local='http://127.0.0.1:17654';
const actions={restore:'Відновити копію',verify:'Перевірити резервну копію',switch:'Перемкнутися',promote:'Закріпити як основну',delete:'Видалити'};
const states={active:'Активна база',restored:'Відновлена копія',retired:'Попередня база',restoring:'Відновлення не завершено',deleting:'Видалення не завершено'};
function encodeTicket(value:unknown){const b=new TextEncoder().encode(JSON.stringify(value));return btoa(Array.from(b,c=>String.fromCharCode(c)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
const refusal:Record<string,string>={insufficient_restore_headroom:'Недостатньо вільного місця для безпечного відновлення на Aiven Free.',fresh_backup_required:'Спочатку перевір свіжу копію поточної бази.',source_has_sessions:'Перемикання скасовано: залишилися підключення до попередньої бази. Роботу попередньої бази підтверджено. Онови перелік перед повторною спробою.',source_resume_unconfirmed:'Не підтверджено стан попередньої бази. Не повторюй операцію; звір підключення у локальному помічнику.',source_changed_since_backup:'Робочі дані змінилися після створення копії. Потрібна нова перевірена копія.',backup_does_not_match_current_data:'Копія не відповідає поточним даним. Завантаж свіжу копію.',historical_access_reapproval_required:'У копії відрізняються права доступу. Перемикання заблоковано до повторного підтвердження.',rollback_has_new_writes:'Повернення заблоковано: між базами є нові записи. Спочатку потрібна їх звірка.',local_confirmation_required:'Підтверди дію у вікні локального помічника. Якщо час вийшов, онови перелік і повтори.',operation_pending_or_replayed:'Є незавершена операція. Потрібна звірка.'};

export function LocalManagerPanel({enabled,signerSpki,modern=false}:{enabled:boolean;signerSpki:string|null;modern?:boolean}){
 const [pairing,setPairing]=useState(''),[catalog,setCatalog]=useState<Catalog|null>(null),[file,setFile]=useState<File|null>(null),[proof,setProof]=useState<BrowserBackupProof|null>(null),[choice,setChoice]=useState<Choice|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(false);
 const running=useRef(false),sequence=useRef(0),confirmationRef=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{if(choice&&confirmationRef.current){confirmationRef.current.focus();confirmationRef.current.scrollIntoView?.({block:"nearest"});}},[choice]);
 const active=catalog?.entries.find(e=>e.id===catalog.activeDatabaseId&&e.state==='active');
 const valid=!!catalog&&!!active&&catalog.entries.some(e=>e.id===catalog.primaryDatabaseId)&&catalog.entries.filter(e=>e.state==='active').length===1&&new Set(catalog.entries.map(e=>e.id)).size===catalog.entries.length;
 const locked=!enabled||!valid||!!catalog?.busyOperation||busy;
 const freshRecovery=!!catalog?.recoveryVerifiedAt&&Date.now()-catalog.recoveryVerifiedAt<=30*60_000&&catalog.recoveryVerifiedAt<=Date.now();
 function notice(text:string,failed=false){setMessage(text);setError(failed);}
 async function refresh(){
   if(!enabled||!pairing||running.current)return;
   running.current=true;setBusy(true);setCatalog(null);setChoice(null);
   try{const r=await fetch(local+'/catalog',{headers:{Authorization:'Bearer '+pairing},cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(10000)});
     if(!r.ok)throw Error('unavailable');
     const v=await r.json();if(!Array.isArray(v.entries)||typeof v.revision!=='number')throw Error('invalid');
     setCatalog(v);notice(v.busyOperation?'Є незавершена операція. Спочатку звір стан у локальному помічнику.':'Локальний помічник підключено.');
   }catch{notice('Не вдалося підключити локальний помічник. Запусти його на ПК, перевір код і дозвіл браузера на локальне підключення.',true);}
   finally{running.current=false;setBusy(false);}
 }
 async function checkFile(){
   if(!file||!signerSpki||running.current)return;
   const seq=++sequence.current;running.current=true;setBusy(true);setProof(null);
   try{const p=await verifyBrowserBackup(file,signerSpki);if(seq===sequence.current){setProof(p);notice('Підпис файла дійсний. Це ще не підтвердження відновлення.');}}
   catch{if(seq===sequence.current)notice('Не вдалося підтвердити підпис або формат файла.',true);}
   finally{running.current=false;setBusy(false);}
 }
 async function execute(event:FormEvent<HTMLFormElement>){
   event.preventDefault();if(locked||!choice||!active||!catalog||running.current)return;
   const data=new FormData(event.currentTarget),password=data.get('password');
   if(typeof password!=='string'||!password||data.get('confirm')!=='yes')return;
   (event.currentTarget.elements.namedItem('password') as HTMLInputElement).value='';
   const isFile=choice.kind==='restore'||choice.kind==='verify';
   if(isFile&&(!file||!proof))return;
   const common={kind:choice.kind,activeDatabaseId:active.id,activeRevision:active.revision,catalogRevision:catalog.revision};
   const intent='target' in choice?{...common,targetId:choice.target.id,targetRevision:choice.target.revision,confirmation:choice.target.id}:{...common,fileHash:proof!.ciphertextSha256,fileBytes:proof!.bytes};
   running.current=true;setBusy(true);notice('Виконується захищена операція. Якщо помічник просить підтвердження, введи ТАК у його вікні. Не закривай сторінку.');
   try{
     const a=await fetch('/api/admin/backups/ticket',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({intent,password}),cache:'no-store'});
     if(!a.ok){notice('Не підтверджено доступ, пароль або актуальність робочої бази.',true);return;}
     const ticket=await a.json();
     const r=await fetch(local+'/execute',{method:'POST',headers:{Authorization:'Bearer '+pairing,'X-MRNode-Ticket':encodeTicket(ticket),...(isFile?{'Content-Type':'application/octet-stream'}:{})},body:isFile?file:undefined,credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(660000)});
     const result=await r.json();
     if(!r.ok||result.status!=='completed'||!result.catalog){setCatalog(null);notice(refusal[result.code]??'Операцію не підтверджено. Онови перелік і звір стан, не повторюй автоматично.',true);setChoice(null);return;}
     setCatalog(result.catalog);setChoice(null);notice('Операцію підтверджено. Перелік баз оновлено.');
   }catch{setCatalog(null);setChoice(null);notice('Зв’язок перервано. Спочатку онови перелік баз, не повторюй операцію.',true);}
   finally{running.current=false;setBusy(false);}
 }
 return <section className={modern?styles.manager:"space-y-5 min-w-0"}>
  <Card className={cn("space-y-3 p-4 sm:p-6",modern&&styles.surface)}>
   <h2 className="flex items-center gap-2 font-semibold text-lg"><LockKeyhole className="h-5 w-5 text-brand-teal"/>Локальний помічник {valid&&<span className="ml-auto text-sm font-medium text-emerald-700 dark:text-emerald-300">Підключено</span>}</h2>
   <p className="text-sm text-slate-600 dark:text-slate-300">Запусти помічник MRNode на своєму комп’ютері та введи його одноразовий код. Ключ відновлення і доступ до хостингу не передаються на сайт.</p>
   {!enabled?<p role="status" className="text-sm text-amber-800 dark:text-amber-200">Керування базами ще не ввімкнено для цього середовища.</p>:<div className="flex flex-col sm:flex-row sm:items-end gap-2"><div className="space-y-1 flex-1 min-w-0"><label htmlFor="pairing-code" className="text-sm font-medium">Код підключення</label><Input id="pairing-code" type="password" value={pairing} disabled={busy} autoComplete="off" onChange={e=>{setPairing(e.target.value);setCatalog(null);setChoice(null);}}/></div><Button variant="outline" disabled={busy||!pairing} onClick={refresh} className="min-h-11 gap-2"><RefreshCw className="h-4 w-4"/>{catalog?'Оновити стан':'Підключити'}</Button></div>}
   {valid&&<a href="#database-catalog" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-teal hover:underline">До переліку баз</a>}
  </Card>
  <div className="grid min-w-0 gap-4 lg:grid-cols-2">
  <DownloadPanel modern={modern}/>
  <Card className={cn("min-w-0 space-y-3 p-4 sm:p-6",modern&&styles.surface)}>
   <h2 className="flex items-center gap-2 font-semibold text-lg"><FileCheck2 className="h-5 w-5 text-brand-teal"/>Файл резервної копії</h2>
   <p className="text-sm text-slate-600 dark:text-slate-300">Вибери .mrnode, перевір підпис. Для відновлення файл передається лише локальному помічнику, не на публічний сервер.</p>
   <label htmlFor="restore-file" className="text-sm font-medium">Локальний файл</label><Input id="restore-file" type="file" accept=".mrnode" className="h-auto min-h-11 max-w-full py-2" disabled={busy||!signerSpki} onChange={e=>{sequence.current++;setFile(e.target.files?.[0]??null);setProof(null);setChoice(null);}}/>
   {file&&<p className="break-all text-sm">{file.name} · {file.size<1024*1024?Math.max(1,Math.round(file.size/1024))+' КБ':(file.size/1024/1024).toFixed(1)+' МБ'}</p>}
   {proof&&<p className="text-sm text-emerald-700 dark:text-emerald-300">Підпис підтверджено. Перевірка підпису не підтверджує відновлення.</p>}
   <div className="flex flex-wrap gap-2"><Button variant="outline" className="min-h-11" disabled={busy||!file||!signerSpki||file.size>MAX_BROWSER_BACKUP_BYTES} onClick={checkFile}>Перевірити підпис</Button><Button className="min-h-11" disabled={locked||!proof} onClick={()=>setChoice({kind:'restore'})}>Відновити в окрему базу</Button><Button variant="outline" className="min-h-11" disabled={locked||!proof} onClick={()=>setChoice({kind:'verify'})}>Контрольне відновлення бекапу</Button></div>
  </Card>
  </div>
  <div id="database-catalog" className="space-y-3 scroll-mt-4">
   <h2 className="font-semibold text-xl">Бази даних</h2>
   {valid&&active&&catalog?<><p className="text-sm text-slate-600 dark:text-slate-300">{freshRecovery?'Останнє незалежне відновлення поточної копії: '+new Date(catalog.recoveryVerifiedAt!).toLocaleString('uk-UA'):'Перед перемиканням, закріпленням або видаленням перевір свіжий бекап поточної бази.'}</p>
    <ul className="grid gap-3 min-w-0 lg:grid-cols-2">
    {[...catalog.entries].sort((a,b)=>Number(b.id===active.id)-Number(a.id===active.id)).map(e=>{
      const isActive=e.id===active.id;
      return <li key={e.id} className="min-w-0"><Card className={`h-full min-w-0 space-y-3 p-4 sm:p-5 ${isActive?'border-emerald-300 dark:border-emerald-700':''}`}>
        <div className="flex gap-3 items-start"><span className={`rounded-xl p-3 shrink-0 ${isActive?'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300':'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-200'}`}><Database className="h-5 w-5"/></span><div className="min-w-0"><h3 className="font-semibold break-words">{e.label}</h3><p className="text-sm text-slate-600 dark:text-slate-300">{isActive?(catalog.primaryDatabaseId===e.id?'Основна • активна зараз':'Активна зараз'):catalog.primaryDatabaseId===e.id?'Основна • неактивна':states[e.state]}</p></div></div>
        {isActive?<p className="text-sm">Активну базу видалити неможливо.</p>:e.retentionHold?<p className="text-sm">Збережена для безпечного повернення.</p>:null}
        <div className="flex flex-wrap gap-2">
        {isActive?catalog.entries.filter(x=>x.retentionHold&&x.state==='retired').map(x=><Button key={x.id} className="min-h-11" disabled={locked||!freshRecovery} onClick={()=>setChoice({kind:'promote',target:x})}>Закріпити як основну{catalog.entries.filter(y=>y.retentionHold&&y.state==='retired').length>1?' (попередня: '+x.label+')':''}</Button>):e.managed&&['restored','retired'].includes(e.state)?<><Button variant="outline" className="min-h-11 gap-2" disabled={locked||!freshRecovery} onClick={()=>setChoice({kind:'switch',target:e})}><ArrowRightLeft className="h-4 w-4"/>Перемкнутися</Button>{!e.retentionHold&&catalog.primaryDatabaseId!==e.id&&<Button variant="outline" className="min-h-11 gap-2 text-red-700 dark:text-red-300" disabled={locked||!freshRecovery} onClick={()=>setChoice({kind:'delete',target:e})}><Trash2 className="h-4 w-4"/>Видалити</Button>}</>:null}
        </div></Card></li>;
    })}
    </ul></>:<Card className="p-4 text-sm text-slate-600 dark:text-slate-300">Підключи локальний помічник, щоб отримати підтверджений перелік.</Card>}
  </div>
  {choice&&active&&<Card className="space-y-3 p-4 sm:p-5">
    <h3 ref={confirmationRef} tabIndex={-1} className="font-semibold focus:outline-none">{actions[choice.kind]}</h3>
    <p className="text-sm break-words">{'target' in choice?choice.kind==='switch'?active.label+' → '+choice.target.label:choice.target.label:file?.name}</p>
    <p className="text-sm rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{choice.kind==='switch'?'Записи не переносяться автоматично. Стару базу буде збережено, а сайт може тимчасово бути недоступним.':choice.kind==='delete'?'Видалення незворотне; підтверди саме цю неактивну базу.':choice.kind==='promote'?'Попередня база залишиться на місці, але можна буде окремо підтвердити її видалення.':'Робоча база не змінюється.'}</p>
    <form onSubmit={execute} className="space-y-3" key={choice.kind+('target'in choice?choice.target.id:'file')}>
     <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="confirm" value="yes" required disabled={busy}/>Підтверджую вказану дію.</label>
     <label className="block text-sm font-medium" htmlFor="operation-password">Пароль MRNode для підтвердження дії</label><Input id="operation-password" name="password" type="password" required autoComplete="current-password" disabled={busy} className="max-w-sm"/>
     <div className="flex flex-wrap gap-2"><Button type="submit" className="min-h-11" disabled={locked}>Підтвердити</Button><Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={()=>setChoice(null)}>Скасувати</Button></div>
    </form>
  </Card>}
  {message&&<Card role={error?'alert':'status'} className={`p-4 text-sm ${error?'text-red-700 dark:text-red-300':'text-slate-700 dark:text-slate-200'}`}><span className="flex gap-2"><ShieldCheck className="h-5 w-5 shrink-0"/>{message}</span></Card>}
 </section>;
}
