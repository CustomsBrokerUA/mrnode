import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { recoveryConfig } from '@/lib/password-recovery-policy';
import { RecoveryForm } from './recovery-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
    title: 'Відновлення пароля',
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
};

export default function ForgotPasswordPage() {
    if (!recoveryConfig()) notFound();
    return <RecoveryForm mode="request" />;
}
