import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { recoveryConfig } from '@/lib/password-recovery-policy';
import { RecoveryForm } from '../forgot-password/recovery-form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
    title: 'Новий пароль',
    referrer: 'no-referrer',
    robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
    if (!recoveryConfig()) notFound();
    return <RecoveryForm mode="reset" />;
}
