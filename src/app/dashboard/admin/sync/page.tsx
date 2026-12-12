import { auth } from '@/auth';
import { notFound } from 'next/navigation';
import AdminSyncPageClient from './page-client';
import { BackgroundHealth } from './background-health';

export const dynamic = 'force-dynamic';

export default async function AdminSyncPage({ searchParams }: {
  searchParams: Promise<{ background?: string; backgroundPage?: string }>;
}) {
  const session = await auth();

  if (!session?.user?.email || session.user.email !== 'andrii@brokerua.com') {
    notFound();
  }

  const params = await searchParams;
  const requested = Number(params.backgroundPage);
  const page = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 250) : 1;
  return <>
    <BackgroundHealth page={page} onlyFailures={params.background === 'failures'} />
    <AdminSyncPageClient />
  </>;
}
