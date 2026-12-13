import { Button, Input, Label } from '@/components/ui';
import { backgroundHealthPageSize, backgroundHealthQueryLimit, normalizeBackgroundHealthQuery, readBackgroundHealth } from './background-health-data';
import {
    customsProviderWordingForAttempt, isBackgroundSyncAttemptResult, safeBackgroundSyncEvidence, syncAttemptCopy, syncOriginCopy,
} from '@/lib/background-sync-diagnostics';

import { SyncPauseControl } from './sync-pause-control';

const batchSize = backgroundHealthPageSize;
const time = new Intl.DateTimeFormat('uk-UA', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv',
});

export async function BackgroundHealth({ page, onlyFailures, query: rawQuery }: {
    page: number; onlyFailures: boolean; query?: string | string[];
}) {
    const query = normalizeBackgroundHealthQuery(rawQuery);
    const rows = await readBackgroundHealth({ page, onlyFailures, query });
    const url = (n: number, problems = onlyFailures, term = query) => {
        const params = new URLSearchParams();
        if (n > 1) params.set('backgroundPage', String(n));
        if (problems) params.set('background', 'failures');
        if (term) params.set('backgroundQuery', term);
        return `/dashboard/admin/sync${params.size ? '?' + params : ''}#background-health`;
    };
    return <section id="background-health" aria-label="Автосинхронізація" className="mb-6 grid gap-4 rounded-xl border p-4">
        <div><h1 className="text-lg font-semibold">Автосинхронізація</h1>
            <p className="text-sm text-muted-foreground">Остання планова спроба по компаніях. Цей екран не запускає запитів до митниці.</p></div>
        <form action="/dashboard/admin/sync#background-health" method="get" className="grid gap-2 sm:max-w-lg">
            <Label htmlFor="background-query">Пошук компанії в автосинхронізації</Label>
            {onlyFailures && <input name="background" type="hidden" value="failures" />}
            <div className="flex flex-wrap items-center gap-2">
                <Input id="background-query" name="backgroundQuery" type="search" defaultValue={query}
                    maxLength={backgroundHealthQueryLimit} placeholder="Назва компанії або код" className="min-w-0 grow basis-44" />
                <Button type="submit">Знайти</Button>
                {query && <a className="px-2 py-2 text-sm underline" href={url(1, onlyFailures, '')}>Очистити</a>}
            </div>
        </form>
        <nav aria-label="Фільтр автосинхронізації" className="flex flex-wrap gap-4 text-sm">
            <a aria-current={!onlyFailures ? 'page' : undefined} className="underline" href={url(1, false)}>{query ? 'Усі результати' : 'Усі зі станом синхронізації'}</a>
            <a aria-current={onlyFailures ? 'page' : undefined} className="underline" href={url(1, true)}>Лише зі збоями</a>
        </nav>
        {!rows.length && <p>{query ? (onlyFailures ? 'За цим пошуком збоїв не знайдено.' : 'За цим пошуком компаній не знайдено.') : 'На цій сторінці немає записів.'}</p>}
        <ul className="grid gap-3">{rows.slice(0, batchSize).map(({ company, state: row }) => {
            if (!row) return <li key={company.id} className="min-w-0 rounded-lg border p-3">
                <strong className="break-words">{company.name}</strong>
                <p className="text-sm text-muted-foreground">Код: {company.edrpou}</p>
                <p>Історії автосинхронізації ще немає.</p>
            </li>;
            const result = isBackgroundSyncAttemptResult(row.lastAttemptResult) ? row.lastAttemptResult : null;
            const evidence = safeBackgroundSyncEvidence({ origin: row.lastAttemptOrigin, status: row.lastAttemptHttpStatus });
            const { origin, httpStatus } = evidence;
            const providerWording = customsProviderWordingForAttempt(result, evidence);
            const next = row.nextRunAt && row.lastAttemptKind === 'list' && row.nextListAt
                ? new Date(Math.max(+row.nextRunAt, +row.nextListAt)) : row.nextRunAt;
            const action = row.blockedReason === 'TOKEN_OR_COMPANY'
                ? 'Звірте підключення компанії та збережений токен.'
                : result === 'initiator-not-registered'
                    ? 'Власнику: у «Моїй акредитації» звірте, чи є в картці підприємства особа, під чиїм КЕП створено токен. Якщо її немає, використайте токен уповноваженої особи або актуалізуйте картку.'
                : result === 'auth-denied' ? 'Власнику варто перевірити доступ у кабінеті митниці.'
                : result === 'credential' || origin === 'company-access' ? 'Перевірте налаштування доступу в MRNode.'
                : (result === 'request-rejected' || result === 'request-format' || result === 'request-messagebody-format' || result === 'request-type-unsupported') ? 'Звірте технічний код із вимогами митниці.'
                : origin === 'processing' || origin === 'validation' ? 'Перевірте обробку даних у MRNode.'
                : result === 'invalid-response' ? 'Перевірте, чи не змінився формат відповіді.'
                : result === 'rate-limit' || result === 'rate-limit-provider-400' || result === 'transient' ? 'Перевірте результат наступної планової спроби.' : null;
            return <li key={company.id} className="min-w-0 rounded-lg border p-3">
                <strong className="break-words">{company.name}</strong>
                <p className="text-sm text-muted-foreground">Код: {company.edrpou}</p>
                <p>{row.pausedAt ? `Автосинхронізацію призупинено (${time.format(row.pausedAt)}, Київ)` : row.blockedReason === 'TOKEN_OR_COMPANY' ? 'Підключення компанії потребує перевірки'
                    : result ? syncAttemptCopy[result] : 'Результат ще не зафіксовано'}</p>
                {row.lastAttemptAt && <p className="text-sm text-muted-foreground">Остання спроба (Київ): {time.format(row.lastAttemptAt)}</p>}
                <p className="text-sm text-muted-foreground">Остання успішна синхронізація (Київ): {row.lastCompletedAt ? time.format(row.lastCompletedAt) : 'ще немає'}</p>
                {action && <p className="text-sm">{action}</p>}
                <details className="mt-1 text-sm"><summary className="cursor-pointer">Технічні деталі</summary>
                    {row.lastAttemptKind === 'list' && <p>Операція: список декларацій (60.1)</p>}
                    {row.lastAttemptKind === 'detail' && <p>Операція: деталі декларації (61.1)</p>}
                    {origin && <p>Етап: {syncOriginCopy[origin]}</p>}
                    {httpStatus !== null && <p>Код HTTP: {httpStatus}</p>}
                    {providerWording && <p>Текст митниці: <q>{providerWording}</q></p>}
                    {!row.pausedAt && !row.blockedReason && next && +next > Date.now() && <p>{row.lastAttemptKind === 'list' ? 'Перевірка списку не раніше (Київ):' : 'Плановий запуск не раніше (Київ):'} {time.format(next)}</p>}
                </details>
                <SyncPauseControl key={`${company.id}:${Boolean(row.pausedAt)}`} companyId={company.id} paused={Boolean(row.pausedAt)} />
            </li>;
        })}</ul>
        <nav aria-label="Сторінки автосинхронізації" className="flex gap-4 text-sm">
            {page > 1 && <a className="underline" href={url(page - 1)}>Попередня</a>}
            {rows.length > batchSize && <a className="underline" href={url(page + 1)}>Наступна</a>}
        </nav>
    </section>;
}
