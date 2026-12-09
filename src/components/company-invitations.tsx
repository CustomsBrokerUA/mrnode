'use client';

import { useEffect, useState } from 'react';
import { cancelInvitation, getInvitations } from '@/actions/companies';
import { Button } from '@/components/ui';

type Row = NonNullable<Awaited<ReturnType<typeof getInvitations>>['invitations']>[number];
const statusNames: Record<string, string> = {
    PENDING: 'Очікує відповіді',
    ACCEPTED: 'Прийнято',
    REJECTED: 'Відхилено',
    EXPIRED: 'Строк минув',
    CANCELLED: 'Скасовано',
};
const date = new Intl.DateTimeFormat('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Kyiv' });

export function CompanyInvitations({ companyId, revision }: { companyId: string; revision: number }) {
    const [rows, setRows] = useState<Row[] | null>(null);
    const [refresh, setRefresh] = useState(0);
    const [error, setError] = useState('');
    const [confirmation, setConfirmation] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let current = true;
        void getInvitations(companyId).then(result => {
            if (!current) return;
            setRows(result.invitations ?? []);
            setError(result.error ?? '');
        }).catch(() => {
            if (current) { setRows([]); setError('Не вдалося завантажити запрошення.'); }
        });
        return () => { current = false; };
    }, [companyId, revision, refresh]);

    async function cancel(id: string) {
        setBusy(true);
        setError('');
        try {
            const result = await cancelInvitation(companyId, id);
            if (!result.success) setError(result.error || 'Не вдалося скасувати запрошення.');
            else {
                setConfirmation(null);
                setRows(old => old?.map(row => row.id === id ? { ...row, status: 'CANCELLED' } : row) ?? null);
            }
        } catch {
            setError('Не вдалося скасувати запрошення. Спробуйте ще раз.');
        } finally { setBusy(false); }
    }

    return <section aria-label="Надіслані запрошення" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
        <h3 className="text-sm font-semibold">Надіслані запрошення</h3>
        {error && <div className="flex flex-wrap items-center gap-2 text-sm">
            <p role="alert">{error}</p>
            <Button type="button" variant="outline" onClick={() => setRefresh(r => r + 1)}>Оновити список</Button>
        </div>}
        {!rows && !error && <p role="status" className="text-sm">Завантажуємо запрошення…</p>}
        {rows?.length === 0 && !error && <p className="text-sm">Запрошень ще немає.</p>}
        {rows && rows.length > 0 && <ul className="space-y-2">
            {rows.map(row => <li key={row.id} className="rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                        <p className="font-medium [overflow-wrap:anywhere]">{row.email}</p>
                        <p>{row.role === 'VIEWER' ? 'Переглядач' : 'Учасник'} · {statusNames[row.status] ?? 'Неактивне'}</p>
                        {row.status === 'PENDING' && <p className="text-slate-600 dark:text-slate-400">Діє до {date.format(new Date(row.expiresAt))}</p>}
                    </div>
                    {row.status === 'PENDING' && confirmation !== row.id && <Button type="button"
                        variant="outline" disabled={busy} onClick={() => setConfirmation(row.id)}>
                        Скасувати запрошення
                    </Button>}
                </div>
                {row.status === 'PENDING' && confirmation === row.id && <div className="mt-2 space-y-2">
                    <p>Посилання перестане діяти. Уже надані доступи не зміняться.</p>
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" disabled={busy} onClick={() => void cancel(row.id)}>Підтвердити скасування</Button>
                        <Button type="button" variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>Залишити</Button>
                    </div>
                </div>}
            </li>)}
        </ul>}
    </section>;
}
