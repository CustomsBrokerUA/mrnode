import { notFound } from 'next/navigation';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { readMailHealth } from '@/lib/invitation-mail-health-store';
import { MailCheck } from './mail-check';

export default async function MailCheckPage() {
    if (!(await isInviteMailMonitorOperator())) notFound();
    const health = await readMailHealth();
    return <MailCheck activeSubject={health?.subject || undefined}
        acceptedAt={health?.probeAcceptedAt?.toISOString()}
        checkStatus={health?.status || undefined} />;
}
