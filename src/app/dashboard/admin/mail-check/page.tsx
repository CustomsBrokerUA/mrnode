import { notFound } from 'next/navigation';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { MailCheck } from './mail-check';

export default async function MailCheckPage() {
    if (!(await isInviteMailMonitorOperator())) notFound();
    return <MailCheck />;
}
