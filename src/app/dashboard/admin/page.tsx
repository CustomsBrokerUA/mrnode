import { currentAccessAdmin } from '@/lib/admin-company-access';
import { notFound } from 'next/navigation';
import { currentSimpleBackupOwner } from '@/lib/simple-database-backup/runtime';
import AdminPageClient from './page-client';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  if (!await currentAccessAdmin()) notFound();

  return <AdminPageClient canViewBackups={!!await currentSimpleBackupOwner()} mobileCabinetRollout={isMobileCabinetRolloutEnabled(true)} />;
}
