import type { DatabaseCatalog, DatabaseState } from '@/lib/admin-database-backup/catalog-policy';

const stateNames: Record<DatabaseState, string> = {
    active: 'Зараз робоча',
    restored: 'Відновлена копія',
    retired: 'Попередня робоча база',
    restoring: 'Відновлюється в окремому середовищі',
    deleting: 'Видалення в роботі',
};

export function DatabaseInventory({ catalog }: { catalog: DatabaseCatalog }) {
    return (
        <section aria-labelledby="database-inventory-heading" className="space-y-4">
            <div>
                <h2 id="database-inventory-heading" className="text-xl font-semibold">Бази даних</h2>
                <p className="text-sm text-slate-600 dark:text-slate-300">MRNode використовує лише одну робочу базу. Інші бази залишаються окремими та не синхронізуються з митницею.</p>
            </div>
            {catalog.entries.length === 0 && <p role="status">Поки немає підтверджених підключень.</p>}
            <ul className="grid gap-3 md:grid-cols-2">
                {catalog.entries.map((entry) => (
                    <li key={entry.id} className="min-w-0 space-y-2 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
                        <h3 className="break-words text-lg font-medium">{entry.label}</h3>
                        <p>{stateNames[entry.state]}</p>
                        {entry.id === catalog.activeDatabaseId
                            ? <p className="text-sm text-slate-600 dark:text-slate-300">Цю базу не можна видалити, доки вона робоча.</p>
                            : entry.retentionHold
                                ? <p className="text-sm text-slate-600 dark:text-slate-300">Збережено для можливого повернення.</p>
                                : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}
