import { currentAccessAdmin } from '@/lib/admin-company-access';
import { notFound } from 'next/navigation';
import AdminCompaniesPageClient from './page-client';

export const dynamic = 'force-dynamic';

export default async function AdminCompaniesPage() {
  if (!await currentAccessAdmin()) notFound();

  return <AdminCompaniesPageClient />;
}
