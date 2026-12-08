'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import { ArrowLeft } from 'lucide-react';
import { requestPasswordRecovery, resetPasswordFromLink } from '@/actions/password-recovery';
import { Button, Card, Input, Label, PasswordInput } from '@/components/ui';

export function RecoveryForm({ mode }: { mode: 'request' | 'reset' }) {
    const [pending, startTransition] = useTransition();
    const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
    const [finished, setFinished] = useState(false);
    const [screen, setScreen] = useState<'loading' | 'ready' | 'invalid'>('loading');
    const secret = useRef<string | null>(null);

    useEffect(() => {
        let frame = 0;
        function readLink() {
            const fragment = location.hash;
            if (mode === 'reset' && fragment) {
                const token = new URLSearchParams(fragment.slice(1)).get('token');
                secret.current = token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
                // Remove the token from the address bar and current history entry.
                history.replaceState(history.state, '', location.pathname);
            }
            const next = mode === 'reset' && !secret.current ? 'invalid' : 'ready';
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                setScreen(next);
                if (mode === 'reset' && fragment) {
                    setFinished(false);
                    setFeedback(null);
                }
            });
        }
        readLink();
        window.addEventListener('hashchange', readLink);
        return () => {
            window.removeEventListener('hashchange', readLink);
            cancelAnimationFrame(frame);
        };
    }, [mode]);

    const ready = screen === 'ready';

    function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (pending || !ready) return;
        const fields = new FormData(event.currentTarget);
        setFeedback(null);
        startTransition(async () => {
            try {
                if (mode === 'request') {
                    const result = await requestPasswordRecovery(fields.get('email'));
                    setFeedback(result);
                    if (result.ok) setFinished(true);
                    return;
                }
                const result = await resetPasswordFromLink(secret.current, fields.get('password'), fields.get('confirmation'));
                if (result.ok) {
                    secret.current = null;
                    setFinished(true);
                } else setFeedback(result);
            } catch {
                setFeedback({ ok: false, message: 'Не вдалося з’єднатися з MRNode. Спробуйте ще раз.' });
            }
        });
    }

    const reset = mode === 'reset';
    const invalid = screen === 'invalid';
    return <main className="grid min-h-dvh place-items-center bg-slate-50 p-4 sm:p-8">
        <Card className="w-full max-w-sm space-y-5 p-5 sm:p-7">
            <Link href="/login" className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-brand-blue hover:underline">
                <ArrowLeft size={16} aria-hidden="true" /> До входу
            </Link>
            <h1 className="text-2xl font-bold tracking-tight text-brand-blue">
                {reset ? (finished ? 'Пароль змінено' : 'Новий пароль') : 'Відновлення пароля'}
            </h1>
            {reset && finished ? <div className="space-y-3" role="status">
                <p>Попередні сеанси завершено. Увійдіть з новим паролем.</p>
                <Link href="/login" className="inline-flex min-h-11 items-center rounded-lg bg-brand-blue px-4 font-medium text-white">Увійти</Link>
            </div> : invalid ? <div className="space-y-3">
                <p role="status">Посилання недійсне. Запросіть нове посилання на свою пошту.</p>
                <Link href="/forgot-password" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-blue underline">Запросити посилання</Link>
            </div> : !finished && <form method="post" onSubmit={submit} className="space-y-4">
                {reset ? <>
                    <div className="space-y-2">
                        <Label htmlFor="new-password">Новий пароль</Label>
                        <PasswordInput name="password" id="new-password" autoComplete="new-password" required minLength={6} maxLength={72} disabled={!ready || pending} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="confirm-password">Повторіть пароль</Label>
                        <PasswordInput name="confirmation" id="confirm-password" autoComplete="new-password" required minLength={6} maxLength={72} disabled={!ready || pending} />
                    </div>
                </> : <div className="space-y-2">
                    <p className="text-sm text-slate-600">Вкажіть пошту, яку використовуєте для входу в MRNode.</p>
                    <Label htmlFor="recovery-email">Електронна пошта</Label>
                    <Input name="email" id="recovery-email" type="email" autoComplete="email" maxLength={254} required disabled={!ready || pending} />
                </div>}
                <Button type="submit" className="min-h-11 w-full" disabled={!ready || pending}>
                    {pending ? 'Зачекайте…' : reset ? 'Зберегти новий пароль' : 'Надіслати посилання'}
                </Button>
            </form>}
            {feedback && <p role={feedback.ok ? 'status' : 'alert'} className={feedback.ok ? 'text-sm text-slate-700' : 'rounded-lg bg-rose-50 p-3 text-sm text-rose-800'}>
                {feedback.message}
            </p>}
            {reset && !finished && !invalid && <Link href="/forgot-password" className="inline-flex min-h-11 items-center text-sm text-brand-blue underline">
                Запросити нове посилання
            </Link>}
        </Card>
    </main>;
}
