'use client';

import { useEffect, useId, useState } from 'react';
import { Activity } from 'lucide-react';
import { getCompanyOperationLogs } from '@/actions/companies';
import { Button } from '@/components/ui';
import styles from './companies-register.module.css';

type JournalCompany = {
  id: string;
  name: string;
  edrpou: string;
  role: 'OWNER' | 'MEMBER' | 'VIEWER';
  deletedAt?: Date | null;
};

type OperationLog = {
  id: string;
  operation: string;
  status: string;
  details?: string | null;
  durationMs?: number | null;
  createdAt: Date;
};
type JournalState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; logs: OperationLog[] };

const dateFormat = new Intl.DateTimeFormat('uk-UA', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function statusLabel(status: string) {
  switch (status) {
    case 'started': return 'Виконується';
    case 'success': return 'Успішно';
    case 'error': return 'Помилка';
    case 'blocked': return 'Заблоковано';
    default: return status;
  }
}

function OperationEntries({ companyId, modern }: { companyId: string; modern: boolean }) {
  const [request, setRequest] = useState(0);
  const [state, setState] = useState<JournalState>({ status: 'loading' });

  useEffect(() => {
    let current = true;
    void getCompanyOperationLogs(companyId, 100).then(result => {
      if (!current) return;
      setState(result.success && result.logs
        ? { status: 'ready', logs: result.logs }
        : { status: 'error' });
    }).catch(() => {
      if (current) setState({ status: 'error' });
    });
    return () => { current = false; };
  }, [companyId, request]);

  return (
    <div className="space-y-4">
      <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={state.status === 'loading'}
        onClick={() => {
          setState({ status: 'loading' });
          setRequest(value => value + 1);
        }}>
        Оновити
      </Button>
      <div aria-busy={state.status === 'loading'} className="space-y-3">
        {state.status === 'loading' && <p role="status">Завантажуємо операції…</p>}
        {state.status === 'error' && <p role="alert">Не вдалося завантажити операції. Перевірте, чи маєте доступ, і спробуйте оновити.</p>}
        {state.status === 'ready' && state.logs.length === 0 && <p role="status">Операцій поки немає.</p>}
        {state.status === 'ready' && state.logs.map(log => (
          <div key={log.id} className={modern ? styles.entry : "min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/50"}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-all font-medium text-slate-900 dark:text-white">{log.operation}</span>
              <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs dark:bg-slate-700">{statusLabel(log.status)}</span>
              {typeof log.durationMs === 'number' && <span className="text-xs">{log.durationMs} ms</span>}
            </div>
            <div className="mt-1 text-xs">{dateFormat.format(new Date(log.createdAt))}</div>
            {log.details && <div className="mt-2 [overflow-wrap:anywhere]">{log.details}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CompanyOperations({ companies, companyId, onCompanyChange, modern = false }: {
  companies: JournalCompany[];
  companyId: string;
  onCompanyChange: (id: string) => void;
  modern?: boolean;
}) {
  const selectId = useId();
  const eligible = companies.filter(company => !company.deletedAt &&
    (company.role === 'OWNER' || company.role === 'MEMBER'));
  const selected = companyId
    ? eligible.find(company => company.id === companyId)
    : eligible.length === 1 ? eligible[0] : undefined;

  return (
    <section className={modern ? styles.operations : "min-w-0 rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"}>
      <div className="flex items-center gap-3 border-b border-slate-200 p-4 sm:p-6 dark:border-slate-800">
        <span className="shrink-0 rounded-lg bg-brand-blue/10 p-2.5 text-brand-blue dark:bg-brand-teal/20 dark:text-brand-teal">
          <Activity className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Операції</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">Журнал операцій вибраної компанії</p>
        </div>
      </div>
      <div className="space-y-4 p-4 text-sm text-slate-700 sm:p-6 dark:text-slate-300">
        {eligible.length > 1 || (eligible.length === 1 && !selected) ? (
          <div className="max-w-md space-y-1">
            <label htmlFor={selectId} className="block font-medium">Компанія журналу</label>
            <select id={selectId} value={selected?.id ?? ''} onChange={event => onCompanyChange(event.target.value)}
              className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-900">
              <option value="" disabled>Виберіть компанію</option>
              {eligible.map(company => <option key={company.id} value={company.id}>{company.name} · {company.edrpou}</option>)}
            </select>
          </div>
        ) : selected ? <p className="font-medium [overflow-wrap:anywhere]">{selected.name}</p> : null}
        {companyId && !selected && <p role="status">Вибрана компанія більше недоступна для журналу.</p>}
        {selected ? <OperationEntries key={selected.id} companyId={selected.id} modern={modern} /> : eligible.length > 0
          ? <p>Виберіть компанію, щоб переглянути операції.</p>
          : <p>Журнал доступний лише власникам та учасникам невидалених компаній.</p>}
      </div>
    </section>
  );
}
