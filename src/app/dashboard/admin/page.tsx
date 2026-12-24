import { currentAccessAdmin } from '@/lib/admin-company-access';
import { currentDatabaseBackupOwner } from '@/lib/admin-database-backup/owner-access';
import { notFound } from 'next/navigation';
import AdminPageClient from './page-client';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  if (!await currentAccessAdmin()) notFound();

  return <AdminPageClient canViewBackups={Boolean(await currentDatabaseBackupOwner())} />;
}
