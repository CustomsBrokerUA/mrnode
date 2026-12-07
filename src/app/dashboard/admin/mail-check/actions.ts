'use server';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { runInvitationMailProbe } from '@/lib/invitation-email';

export async function sendMonitorProbe() {
    if (!(await isInviteMailMonitorOperator())) return { error: 'Доступ заборонено.' };
    return runInvitationMailProbe();
}
