import { AdminBackLink } from '../_components/admin-back-link';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';
import styles from '../admin-register.module.css';
import { currentAccessAdmin } from '@/lib/admin-company-access';
import { notFound } from 'next/navigation';
import AdminCompaniesPageClient from './page-client';

export const dynamic = 'force-dynamic';

export default async function AdminCompaniesPage() {
  if (!await currentAccessAdmin()) notFound();

  const modern=isMobileCabinetRolloutEnabled(true);
  return <div className={modern?styles.root:"space-y-4"}><AdminBackLink />{modern&&<header className={styles.header}><p className={styles.kicker}>Адміністрування</p><h1 className={styles.title}>Компанії та доступи</h1></header>}<AdminCompaniesPageClient modern={modern} /></div>;
}
