import { AdminBackLink } from '../_components/admin-back-link';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';
import styles from '../admin-register.module.css';
import { currentAccessAdmin } from '@/lib/admin-company-access';
import { backgroundHealthMaxPage } from './background-health-data';
import { notFound } from 'next/navigation';
import AdminSyncPageClient from './page-client';
import { BackgroundHealth } from './background-health';

export const dynamic = 'force-dynamic';

export default async function AdminSyncPage({ searchParams }: {
  searchParams: Promise<{ background?: string; backgroundPage?: string; backgroundQuery?: string | string[] }>;
}) {
  if (!await currentAccessAdmin()) notFound();

  const params = await searchParams;
  const requested = Number(params.backgroundPage);
  const page = Number.isInteger(requested) && requested > 0 ? Math.min(requested, backgroundHealthMaxPage) : 1;
  const modern=isMobileCabinetRolloutEnabled(true);
  return <div className={modern?styles.root:"space-y-4"}>
    <AdminBackLink />
    <BackgroundHealth page={page} onlyFailures={params.background === 'failures'} query={params.backgroundQuery} modern={modern} />
    <AdminSyncPageClient modern={modern} />
  </div>;
}
