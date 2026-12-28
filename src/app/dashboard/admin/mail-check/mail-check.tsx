'use client';
import { useState } from 'react';
import { Button, Input, Label } from '@/components/ui';
import { saveProbeMailboxObservation, sendMonitorProbe } from './actions';

const outcomes = {
    inbox: 'Знайдено у вхідних',
    spam: 'Знайдено у спамі',
    missing: 'Не знайдено',
    unavailable: 'Не вдалося перевірити скриньку',
} as const;

export function MailCheck({ activeSubject, acceptedAt, checkStatus }: {
    activeSubject?: string; acceptedAt?: string; checkStatus?: string;
}) {
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState(false);
    const [mailbox, setMailbox] = useState<keyof typeof outcomes>('inbox');
    const [receivedAt, setReceivedAt] = useState('');
    const needsTime = mailbox === 'inbox' || mailbox === 'spam';

    async function send() {
        setPending(true);
        setError('');
        setSaved(false);
        try {
            const result = await sendMonitorProbe();
            if (!('accepted' in result && result.accepted)) setError(result.error ?? 'Перевірку надсилання не вдалося виконати.');
        } catch {
            setError('Не вдалося завершити перевірку надсилання.');
        } finally {
            setPending(false);
        }
    }

    async function save(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!activeSubject) return;
        setError('');
        setSaved(false);
        setPending(true);
        try {
            const result = await saveProbeMailboxObservation({
                subject: activeSubject, mailbox, receivedAt: needsTime ? new Date(receivedAt).toISOString() : undefined,
            });
            if (result.saved) setSaved(true);
            else setError(result.error ?? 'Результат перевірки не збережено.');
        } catch {
            setError('Перевірте час надходження листа та спробуйте ще раз.');
        } finally {
            setPending(false);
        }
    }

    return <section className="max-w-lg space-y-4">
        <h1 className="text-xl font-semibold">Перевірка пошти MRNode</h1>
        <p>Контрольний лист без коду надійде лише на налаштовану тестову скриньку.</p>
        <Button type="button" disabled={pending} onClick={send}>Надіслати контрольний лист</Button>
        {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
        {saved && <p role="status">Результат збережено.</p>}
        {activeSubject && acceptedAt && (
            <form onSubmit={save} className="space-y-3 rounded-xl border p-4">
                <p>Resend прийняв лист з темою <strong className="break-words">{activeSubject}</strong>. {checkStatus !== 'delivered' && 'Це ще не підтверджує доставку.'}</p>
                {checkStatus === 'delivered' ? <p role="status">Доставку підтверджено.</p> : <>
                    <Label htmlFor="mailbox-outcome">Результат у тестовій скриньці</Label>
                    <select id="mailbox-outcome" className="block w-full rounded border bg-white p-2 dark:bg-slate-900"
                        value={mailbox} onChange={event => setMailbox(event.target.value as keyof typeof outcomes)}>
                        {Object.entries(outcomes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                    </select>
                    {needsTime && <div className="space-y-1">
                        <Label htmlFor="mail-probe-received-at">Місцевий час надходження</Label>
                        <Input type="datetime-local" step="1" id="mail-probe-received-at"
                            value={receivedAt} onChange={event => setReceivedAt(event.target.value)} required />
                    </div>}
                    <Button type="submit" variant="outline" disabled={pending}>Зберегти результат</Button>
                </>}
            </form>
        )}
    </section>;
}
