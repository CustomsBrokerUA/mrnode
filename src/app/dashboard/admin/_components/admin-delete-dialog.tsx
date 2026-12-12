'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { executeAdminDeletion, previewAdminDeletion } from '@/actions/admin-moderation';

export function AdminDeleteDialog({ kind, id, onDeleted }: {
    kind: 'company' | 'user'; id: string; onDeleted: () => Promise<void>;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const openButton = useRef<HTMLButtonElement>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewAdminDeletion>>>();
    const company = kind === 'company';

    async function open() {
        setConfirmation('');
        setError('');
        setPreview(undefined);
        dialog.current?.showModal();
        setBusy(true);
        try { setPreview(await previewAdminDeletion({ kind, id })); }
        catch { setError('Не вдалося завантажити наслідки видалення.'); }
        finally { setBusy(false); }
    }

    return <>
        <Button ref={openButton} type="button" variant="outline" className="border-red-300 text-red-700"
            onClick={open}>{company ? 'Видалити назавжди' : 'Видалити акаунт'}</Button>
        <dialog ref={dialog} aria-label={company ? 'Видалення компанії' : 'Видалення акаунта'}
            onCancel={event => { if (busy) event.preventDefault(); }}
            onClose={() => openButton.current?.focus()}
            className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl overflow-auto rounded-lg border bg-background p-5 text-left text-foreground shadow-xl backdrop:bg-black/50">
            <h2 className="text-xl font-bold">Остаточне видалення</h2>
            {busy && !preview && <p role="status">Завантажую наслідки…</p>}
            {preview?.impact && <form className="mt-3 space-y-3" onSubmit={async event => {
                event.preventDefault();
                const form = event.currentTarget;
                const passwordField = form.elements.namedItem('adminPassword') as HTMLInputElement;
                const password = passwordField.value;
                passwordField.value = '';
                if (busy || !preview.impact || preview.impact.blocked) return;
                setBusy(true); setError('');
                try {
                    const result = await executeAdminDeletion({ kind, id }, { proof: preview.proof, expires: preview.expires, confirmation, password });
                    if (result.error) { setError(result.error); return; }
                    dialog.current?.close();
                    await onDeleted();
                } catch { setError('Не вдалося перевірити результат. Онови список перед повтором.'); }
                finally { setBusy(false); }
            }}>
                <p className="break-words font-semibold">{preview.impact.label}</p>
                <p>Дію не можна скасувати в MRNode. Копії в існуючих резервних збереженнях ця дія не стирає.</p>
                {company ? <>
                    <p><strong>Код: {preview.impact.confirmation}.</strong> Буде видалено архів цієї компанії, токен, запрошення та черги. Акаунти учасників і дані інших компаній залишаться.</p>
                    <p>Декларацій: {preview.impact.counts.declarations}. Записів у кошику: {preview.impact.counts.deletedDeclarations}. Прив’язок акаунтів: {preview.impact.counts.memberships}. Запрошень: {preview.impact.counts.invitations}.</p>
                </> : <>
                    <p>Буде видалено профіль, способи входу, сповіщення та доступи. Поточні сеанси втратять доступ. Компанії, декларації й коментарі в архівах залишаться. Це не забороняє повторну реєстрацію.</p>
                    {preview.impact.companies.length > 0 && <ul className="list-disc pl-5">
                        {preview.impact.companies.map((entry, i) => <li key={i}>{entry.name}{entry.lastOwner ? ' (останній власник)' : ''}</li>)}
                    </ul>}
                </>}
                {preview.impact.blocked ? <p role="alert" className="font-semibold text-red-700">{preview.impact.blocked}</p> : <>
                    <label className="block">Введи {company ? 'код компанії' : 'пошту акаунта'} для підтвердження
                        <input required value={confirmation} onChange={event => setConfirmation(event.target.value)}
                            className="mt-1 block w-full rounded border p-2" autoComplete="off" />
                    </label>
                    <label className="block">Твій пароль MRNode
                        <input required name="adminPassword" type="password" className="mt-1 block w-full rounded border p-2" autoComplete="current-password" />
                    </label>
                    <Button type="submit" className="bg-red-700 text-white hover:bg-red-800"
                        disabled={busy || confirmation.trim() !== preview.impact.confirmation}>Видалити остаточно</Button>
                </>}
            </form>}
            {(error || preview?.error) && <p className="mt-3 text-red-700" role="alert">{error || preview?.error}</p>}
            <Button type="button" variant="outline" className="mt-3" disabled={busy} onClick={() => dialog.current?.close()}>Закрити</Button>
        </dialog>
    </>;
}
