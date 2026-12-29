'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Building2, ChevronRight, History, MoreHorizontal, Plus, RotateCcw, Settings, Trash2, Users, LogOut } from 'lucide-react';
import { MobileWorkspaceSheet } from '../mobile/workspace-sheet';
import type { CompanyCustomsStatus } from '@/lib/company-customs-status';
import { CompanyCustomsConnection } from './company-customs-status';
import styles from './mobile-companies.module.css';
import { cn } from '@/components/ui';

export type MobileCompany = {
  id: string;
  name: string;
  edrpou: string;
  role: 'OWNER' | 'MEMBER' | 'VIEWER';
  isActiveCompany: boolean;
  deletedAt?: Date | null;
  declarationsCount: number;
  syncHistoryCount: number;
  customsStatus?: CompanyCustomsStatus;
};

const roleLabels = {
  OWNER: 'Власник компанії',
  MEMBER: 'Учасник із правом роботи з деклараціями',
  VIEWER: 'Переглядач без права редагування',
} satisfies Record<MobileCompany['role'], string>;

export function AddMobileCompany({ modern = false }: { modern?: boolean } = {}) {
  return <Link href="/dashboard/companies/new" className={cn(styles.add, modern && styles.addModern)}>
    <span className={styles.addIcon}><Plus size={19} aria-hidden="true" /></span>
    <span><strong>Додати компанію</strong><small>Підключити компанію до кабінету</small></span>
    <ChevronRight size={19} aria-hidden="true" />
  </Link>;
}

type Props = {
  modern?: boolean;
  companies: MobileCompany[];
  onActivate: (company: MobileCompany) => Promise<void>;
  onMembers: (company: MobileCompany) => void;
  onHistory: (company: MobileCompany) => void;
  onDelete: (company: MobileCompany) => void;
  onLeave: (company: MobileCompany) => void;
  onRestore: (company: MobileCompany) => void;
};

export function MobileCompaniesList({ companies, onActivate, onMembers, onHistory, onDelete, onLeave, onRestore, modern = false }: Props) {
  const [open, setOpen] = useState<{ id: string; view: 'more' | 'details' } | null>(null);
  const [activating, setActivating] = useState<string | null>(null);
  const selected = companies.find(company => company.id === open?.id);
  const close = () => setOpen(null);

  const activate = async (company: MobileCompany) => {
    if (activating || company.deletedAt || company.isActiveCompany) return;
    setActivating(company.id);
    try {
      await onActivate(company);
    } finally {
      setActivating(null);
    }
  };

  const run = (handler: (company: MobileCompany) => void, company: MobileCompany) => {
    close();
    handler(company);
  };

  return (
    <section aria-label="Ваші компанії" className={cn(styles.listSection, modern && styles.modern)}>
      <h2>Ваші компанії <span className={styles.count}>{companies.length}</span></h2>
      {companies.length === 0 && <p className={styles.empty}>У цьому акаунті ще немає компаній.</p>}
      <ul className={styles.list}>
        {companies.map(company => <li key={company.id}><article className={styles.card} data-active={company.isActiveCompany || undefined}>
          <div className={styles.cardTop}>
            <span className={styles.cardIcon}><Building2 size={18} aria-hidden="true" /></span>
            <div className={styles.cardText}>
              <h3>{company.name}</h3>
              <p className={styles.role}>{roleLabels[company.role]}</p>
              <p className={styles.code}>Код компанії: {company.edrpou}</p>
              {company.isActiveCompany && !company.deletedAt && <span className={styles.active}>Активна компанія</span>}
              {!!company.deletedAt && <span className={styles.deleted}>Видалена</span>}
            </div>
          </div>
          {!company.deletedAt && company.customsStatus &&
            <CompanyCustomsConnection status={company.customsStatus} companyId={company.id} role={company.role} showAction={false} />}
          <div className={styles.actions}>
            {company.deletedAt ? (
              company.role === 'OWNER'
                ? <button type="button" className={styles.primary} onClick={() => onRestore(company)}><RotateCcw size={16} aria-hidden="true" /> Відновити компанію</button>
                : <button type="button" className={styles.secondary} aria-haspopup="dialog" onClick={() => setOpen({ id: company.id, view: 'details' })}>Дані компанії</button>
            ) : company.isActiveCompany
              ? <button type="button" className={styles.secondary} aria-haspopup="dialog" onClick={() => setOpen({ id: company.id, view: 'details' })}>Відкрити компанію</button>
              : <button type="button" className={styles.primary} disabled={activating !== null} onClick={() => void activate(company)}>
                {activating === company.id ? 'Перемикаємо…' : 'Зробити активною'}
              </button>}
            <button type="button" className={styles.more} aria-label={`Інші дії: ${company.name}`}
              aria-haspopup="dialog" aria-expanded={open?.id === company.id && open.view === 'more'}
              onClick={() => setOpen({ id: company.id, view: 'more' })}>
              <MoreHorizontal size={21} aria-hidden="true" />
            </button>
          </div>
        </article></li>)}
      </ul>

      <MobileWorkspaceSheet open={!!selected} onClose={close}
        title={open?.view === 'details' ? 'Дані компанії' : 'Дії з компанією'}>
        {selected && <>
          <p className={styles.sheetName}>{selected.name}</p>
          {open?.view === 'details' ? <>
            <dl className={styles.facts}>
              <div><dt>Код компанії</dt><dd>{selected.edrpou}</dd></div>
              <div><dt>Ваша роль</dt><dd>{roleLabels[selected.role]}</dd></div>
              <div><dt>Декларацій</dt><dd>{selected.declarationsCount}</dd></div>
              <div><dt>Синхронізацій</dt><dd>{selected.syncHistoryCount}</dd></div>
            </dl>
            {!selected.deletedAt && selected.customsStatus &&
              <CompanyCustomsConnection status={selected.customsStatus} companyId={selected.id} role={selected.role} />}
            {!selected.deletedAt && <Link href={`/dashboard/settings?section=company&company=${encodeURIComponent(selected.id)}`} className={styles.row} onClick={close}>
              <Settings size={18} aria-hidden="true" /> Налаштування компанії
            </Link>}
          </> : <>
            <button type="button" className={styles.row} onClick={() => setOpen({ id: selected.id, view: 'details' })}>Дані компанії</button>
            {!selected.deletedAt && <>
              <button type="button" className={styles.row} onClick={() => run(onMembers, selected)}>
                <Users size={18} aria-hidden="true" /> Учасники
              </button>
              <button type="button" className={styles.row} onClick={() => run(onHistory, selected)}>
                <History size={18} aria-hidden="true" /> Історія змін
              </button>
              {selected.role === 'OWNER'
                ? <button type="button" className={`${styles.row} ${styles.danger}`} onClick={() => run(onDelete, selected)}>
                  <Trash2 size={18} aria-hidden="true" /> Видалити компанію
                </button>
                : <button type="button" className={`${styles.row} ${styles.danger}`} onClick={() => run(onLeave, selected)}>
                  <LogOut size={18} aria-hidden="true" /> Вийти з компанії
                </button>}
            </>}
            {!!selected.deletedAt && selected.role === 'OWNER' && <button type="button" className={styles.row} onClick={() => run(onRestore, selected)}>
              <RotateCcw size={18} aria-hidden="true" /> Відновити компанію
            </button>}
          </>}
        </>}
      </MobileWorkspaceSheet>
    </section>
  );
}
