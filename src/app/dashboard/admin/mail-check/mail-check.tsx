'use client';
import { useState } from 'react';
import { Button } from '@/components/ui';
import { sendMonitorProbe } from './actions';

export function MailCheck() {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [subject, setSubject] = useState('');
    async function send() {
        setPending(true);
        setError('');
        setSubject('');
        try {
            const result = await sendMonitorProbe();
            if (result.accepted) setSubject(result.subject);
            else setError(result.error ?? 'Перевірку надсилання не вдалося виконати.');
        } catch {
            setError('Перевірку надсилання не вдалося виконати.');
        } finally {
            setPending(false);
        }
    }
    return <section className="max-w-lg space-y-4">
        <h1 className="text-xl font-semibold">Перевірка пошти MRNode</h1>
        <p>Контрольний лист без коду надійде лише на налаштовану тестову скриньку.</p>
        <Button type="button" disabled={pending} onClick={send}>Надіслати контрольний лист</Button>
        {error && <p role="alert">{error}</p>}
        {subject && <p role="status">Сервіс прийняв лист. Перевірте його надходження за темою: <strong>{subject}</strong></p>}
    </section>;
}
