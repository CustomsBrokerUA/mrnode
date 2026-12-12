import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getOwnerDuplicatePreview } from '@/lib/owner-duplicate-preview';

export const dynamic = 'force-dynamic';

const uk = new Intl.NumberFormat('uk-UA');
const dates = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'long', timeStyle: 'short' });

export default async function DuplicatePreviewPage() {
    const preview = await getOwnerDuplicatePreview();
    if (preview.kind === 'hidden') notFound();
    return (
        <main className="mx-auto w-full max-w-3xl min-w-0 space-y-5 px-4 py-6 sm:px-6">
            <Link className="text-sm font-medium underline" href="/dashboard/archive">До архіву</Link>
            <div className="space-y-2">
                <h1 className="text-2xl font-semibold">Попередній перегляд дублів</h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    Це моделювання для власника. Декларації та коментарі залишаються в архіві. Колеги працюють як завжди.
                </p>
            </div>
            {preview.kind === 'unavailable' ? (
                <p role="status" className="rounded-lg border p-4">Зараз не вдалося підготувати перегляд. Архів не змінено.</p>
            ) : (
                <>
                    <p className="break-words text-sm">{preview.company} · доступно до {dates.format(preview.until)} за Києвом</p>
                    <dl className="grid gap-3 sm:grid-cols-3">
                        {([
                            ['Груп з однаковими ідентифікаторами', preview.candidates],
                            ['Підтверджені короткі копії', preview.eligible],
                            ['Поза моделюванням', preview.excluded],
                        ] as const).map(([label, value]) => (
                            <div className="rounded-lg border p-4" key={label}>
                                <dt className="text-sm">{label}</dt>
                                <dd className="mt-1 text-xl font-semibold">{uk.format(value)}</dd>
                            </div>
                        ))}
                    </dl>
                    <section className="space-y-2 rounded-lg border p-4" aria-label="Результат моделювання">
                        <h2 className="font-semibold">Як змінилися б підсумки</h2>
                        <p>Рядків у моделі архіву за всю історію: {uk.format(preview.archiveBefore)} → {uk.format(preview.archiveAfter)}.</p>
                        <p>Митна вартість: {preview.customsSame ? 'без змін' : 'змінилася б'}.</p>
                        <p>Фактурна вартість: {preview.invoiceSame ? 'без змін' : 'змінилася б'}.</p>
                    </section>
                </>
            )}
        </main>
    );
}
