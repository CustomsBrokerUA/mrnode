'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BackupCommand } from '@/lib/admin-database-backup/protected-command';
import type { DatabaseCatalog } from '@/lib/admin-database-backup/catalog-policy';

type Choice =
    | { kind: 'download' | 'upload' }
    | { kind: 'switch' | 'delete' | 'make-active-permanent'; id: string };
type Feedback = { kind: 'error' | 'success'; text: string };
type BackupAuthIssue = 'throttled' | 'verification-failed' | 'access-changed';
export type BackupPanelResult =
    | { status: 'accepted'; catalog?: DatabaseCatalog; download?: Blob }
    | { status: 'denied' | 'stale' | 'busy' | 'unavailable' | 'needs-recovery-point' | 'not-ready' | BackupAuthIssue };
export type BackupPanelAdapter = {
    permanentPromotionEnabled?: boolean;
    promotionCandidateId?: string;
    switchableDatabaseIds?: readonly string[];
    credentialLabel?: string;
    submit(input: { command: BackupCommand; password: string }): Promise<BackupPanelResult>;
    stage(input: { file: File; password: string; catalogRevision: number }): Promise<
        { status: 'verified'; receiptId: string } | { status: 'denied' | 'invalid-file' | 'unavailable' | BackupAuthIssue }
    >;
};
const actionNames = {
    download: 'Зберегти зашифровану копію',
    upload: 'Перевірити файл копії',
    switch: 'Перемкнути базу',
    delete: 'Видалити окрему базу',
    'make-active-permanent': 'Зробити поточну базу основною',
} as const;
const buttonClass = 'min-h-11 rounded-md border px-3 py-2 text-left focus-visible:ring-2 disabled:opacity-60';
const messages = {
    throttled: 'Забагато підтверджень за короткий час. Зачекай до 10 хвилин; базу не перемкнуто.',
    'verification-failed': 'Код або пароль не підтверджено. Введи його ще раз.',
    'access-changed': 'Доступ змінився. Онови сторінку перед повтором.',
    'not-ready': 'Ця база не готова до перемикання. Поточне підключення не змінилося.',
} as const;
function issueText(status: string): string | undefined {
    return Object.hasOwn(messages,status) ? messages[status as keyof typeof messages] : undefined;
}
const fieldClass = 'min-h-11 w-full min-w-0 rounded-md border px-3 py-2';

export function BackupActionPanel({ initialCatalog, adapter }: { initialCatalog: DatabaseCatalog; adapter: BackupPanelAdapter }) {
    const [catalog, setCatalog] = useState(initialCatalog);
    const [choice, setChoice] = useState<Choice | null>(null);
    const [receiptId, setReceiptId] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<Feedback | null>(null);
    const [busy, setBusy] = useState(false);
    const running = useRef(false);
    const formRef = useRef<HTMLFormElement>(null);
    useEffect(() => {
        if (!choice) return;
        formRef.current?.querySelector('input')?.focus({preventScroll:true});
        formRef.current?.scrollIntoView?.({block:'nearest'});
    }, [choice, receiptId]);
    const active = catalog.entries.find(e=>e.id===catalog.activeDatabaseId && e.state==='active');
    const promotionAvailable = Boolean(active && adapter.permanentPromotionEnabled &&
        (!adapter.promotionCandidateId || adapter.promotionCandidateId === active.id));
    const target = choice && 'id' in choice ? catalog.entries.find(x => x.id === choice.id) : undefined;
    const open = (next: Choice) => { setChoice(next); setFeedback(null); setReceiptId(null); };

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!choice || running.current) return;
        const form = event.currentTarget;
        const input = new FormData(form);
        const password = input.get('password');
        if (typeof password !== 'string' || !password) return;
        const passwordInput = form.elements.namedItem('password');
        if (passwordInput instanceof HTMLInputElement) passwordInput.value = '';
        running.current = true;
        setBusy(true);
        setFeedback(null);
        try {
            if (choice.kind === 'upload' && !receiptId) {
                const picker = form.elements.namedItem('backup-file');
                const file = picker instanceof HTMLInputElement ? picker.files?.[0] : undefined;
                if (!(file instanceof File) || !file.size || file.size > 256 * 1024 * 1024) {
                    setFeedback({ kind: 'error', text: 'Вибери файл резервної копії до 256 МіБ.' });
                    return;
                }
                const result = await adapter.stage({ file, password, catalogRevision: catalog.revision });
                if (result.status === 'verified') {
                    setReceiptId(result.receiptId);
                    setFeedback({ kind: 'success', text: 'Файл перевірено. Базу ще не створено і робоче підключення не змінилось.' });
                } else {
                    setFeedback({ kind: 'error', text: result.status === 'invalid-file'
                        ? 'Файл не пройшов перевірку.' : (issueText(result.status) ?? 'Не вдалося підтвердити дію. Файл не відновлено.') });
                }
                return;
            }

            const common = { catalogRevision: catalog.revision };
            let command: BackupCommand;
            if (choice.kind === 'download') command = { ...common, kind: 'download', activeDatabaseId: catalog.activeDatabaseId };
            else if (choice.kind === 'upload' && receiptId) command = { ...common, kind: 'restore-separate', receiptId };
            else if ((choice.kind === 'switch' || choice.kind === 'delete' || choice.kind === 'make-active-permanent') && target) {
                const confirmation = input.get('confirmation');
                if (confirmation !== target.id) {
                    setFeedback({ kind: 'error', text: 'Введений код не збігається з кодом цієї бази.' });
                    return;
                }
                if (choice.kind === 'make-active-permanent') {
                    if (!promotionAvailable || !active || target.state !== 'retired' || !target.retentionHold) return;
                    command = { ...common, kind: choice.kind, activeDatabaseId: active.id, activeRevision: active.revision,
                        retiredDatabaseId: target.id, retiredRevision: target.revision, confirmation };
                } else {
                    if (choice.kind === 'switch' && adapter.switchableDatabaseIds &&
                        !adapter.switchableDatabaseIds.includes(target.id)) return;
                    command = choice.kind === 'switch'
                    ? { ...common, kind: 'switch', fromId: catalog.activeDatabaseId, toId: target.id, toRevision: target.revision, confirmation }
                    : { ...common, kind: 'delete', databaseId: target.id, databaseRevision: target.revision, confirmation };
                }
            } else return;
            const result = await adapter.submit({ command, password });
            if (result.status !== 'accepted') {
                setFeedback({ kind: 'error', text: result.status === 'stale'
                    ? 'Стан баз змінився. Онови сторінку й перевір підключення перед повтором.'
                    : result.status === 'needs-recovery-point' ? 'Спочатку перевір відновлення поточної бази з незалежної резервної копії.'
                        : (issueText(result.status) ?? 'Дію не підтверджено. Перевір стан підключення перед повтором.') });
                return;
            }
            if (command.kind === 'download') {
                if (!result.download) throw new Error('Missing fixture download');
                const url = URL.createObjectURL(result.download);
                const link = document.createElement('a');
                link.href = url;
                link.download = 'backup.mrnode';
                document.body.append(link);
                try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 15_000); }
            }
            if (result.catalog) setCatalog(result.catalog);
            setChoice(null);
            setReceiptId(null);
            setFeedback({ kind: 'success', text: command.kind === 'make-active-permanent' && result.catalog
                ? 'Поточну базу закріплено як основну. Попередню не видалено.'
                : result.catalog
                ? 'Реєстр оновлено. Перевір робочу базу в списку.'
                : command.kind === 'download' ? 'Завантаження копії запущено.' : 'Команду прийнято. Дочекайся підтвердження результату.' });
        } catch {
            // A transport failure is not proof that the adapter did not act.
            setFeedback({ kind: 'error', text: 'Результат невідомий. Онови стан перед повтором.' });
        } finally {
            running.current = false;
            setBusy(false);
        }
    }

    return (
        <section aria-labelledby="backup-actions" className="space-y-3 rounded-lg border p-4">
            <h2 id="backup-actions" className="text-lg font-semibold">Дії з базами на стенді</h2>
            <p className="rounded-md border px-3 py-2 font-semibold" aria-live="polite">Робоча база на стенді: {active?.label ?? 'не визначено'}.</p>
            <p className="text-sm">Спочатку віднови копію в окрему базу. Потім перемкнися на неї. Лише після цього можна закріпити її як основну.</p>
            <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass} disabled={busy} onClick={() => open({ kind: 'download' })}>{actionNames.download}</button>
                <button type="button" className={buttonClass} disabled={busy} onClick={() => open({ kind: 'upload' })}>{actionNames.upload}</button>
            </div>
            {choice && (
                <form ref={formRef} key={choice.kind + ('id' in choice ? choice.id : '')} onSubmit={submit} aria-label="Підтвердження дії з базою" className="space-y-3 rounded-md border p-3">
                    <h3 className="font-semibold">{choice.kind === 'upload' && receiptId ? 'Відновити в окрему базу' : choice.kind === 'switch' && target ? `Перемкнути: «${active?.label ?? 'поточна'}» → «${target.label}»` : actionNames[choice.kind]}</h3>
                    {choice.kind === 'upload' && !receiptId && <label className="block">Файл копії <input className={fieldClass} required name="backup-file" type="file" accept=".mrnode" /></label>}
                    {choice.kind === 'upload' && receiptId && <p>Ця дія не замінить робочу базу.</p>}
                    {target && <label className="block">
                        {choice.kind === 'delete' ? 'Видалення цієї бази не можна скасувати.' : choice.kind === 'make-active-permanent'
                            ? `База «${active?.label ?? 'поточна'}» залишиться основною. Базу «${target.label}» не буде видалено цією дією.`
                            : 'Нові записи автоматично не перенесуться.'}
                        {' '}Введи код цієї бази: <code className="break-all">{target.id}</code>.
                        <input className={fieldClass} required name="confirmation" aria-label="Код бази" autoComplete="off" maxLength={128} />
                    </label>}
                    <label className="block">{adapter.credentialLabel ?? 'Пароль MRNode'} <input className={fieldClass} required maxLength={72} name="password" type="password" autoComplete={adapter.credentialLabel ? 'off' : 'current-password'} /></label>
                    <div className="flex flex-wrap gap-2">
                        <button className={buttonClass} disabled={busy} type="submit">{busy ? 'Перевіряю…' : 'Підтвердити'}</button>
                        <button className={buttonClass} disabled={busy} type="button" onClick={() => { setChoice(null); setReceiptId(null); setFeedback(null); }}>Скасувати</button>
                    </div>
                </form>
            )}
            {feedback && <p role={feedback.kind === 'error' ? 'alert' : 'status'}>{feedback.text}</p>}
            <ul className="space-y-2">
                {catalog.entries.map(entry => (
                    <li key={entry.id} className="min-w-0 rounded-md border p-3">
                        <p className="break-words font-medium">{entry.label}</p>
                        {entry.state === 'active' ? <>
                            <p>Активна зараз. Робочу базу не можна видалити.</p>
                            {promotionAvailable && catalog.entries.filter(previous => previous.state === 'retired' && previous.retentionHold).map(previous => (
                                <button type="button" key={previous.id} className={buttonClass} disabled={busy}
                                    aria-label={`Зробити поточну базу основною замість ${previous.label}`}
                                    onClick={() => open({ kind: 'make-active-permanent', id: previous.id })}>
                                    Закріпити «{entry.label}» як основну
                                </button>
                            ))}
                        </> : entry.managed && (entry.state === 'restored' || entry.state === 'retired') && (
                                <div className="flex flex-wrap items-center gap-2">
                                    {(!adapter.switchableDatabaseIds || adapter.switchableDatabaseIds.includes(entry.id)) &&
                                        <button type="button" className={buttonClass} disabled={busy} onClick={() => open({ kind: 'switch', id: entry.id })}>Перемкнутися на {entry.label}</button>}
                                    {!entry.retentionHold && <button type="button" className={buttonClass} disabled={busy} onClick={() => open({ kind: 'delete', id: entry.id })}>Видалити {entry.label}</button>}
                                    {entry.retentionHold && <p>Попередня база. Захищено для повернення.</p>}
                                </div>
                            )}
                    </li>
                ))}
            </ul>
        </section>
    );
}
