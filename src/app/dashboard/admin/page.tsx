import { currentAccessAdmin } from '@/lib/admin-company-access';
import { notFound } from 'next/navigation';
import AdminPageClient from './page-client';

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  if (!await currentAccessAdmin()) notFound();

  return <AdminPageClient />;
}
