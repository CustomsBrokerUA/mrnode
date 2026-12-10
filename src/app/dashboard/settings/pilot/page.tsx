import React from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui';
import { settingsNavigationPilotScope } from './pilot-access';

export const dynamic = 'force-dynamic';

const legacy = '/dashboard/settings';
const pilot = '/dashboard/settings/pilot';
const areas = [
    { id: 'account', title: 'Акаунт', description: 'Профіль і вхід' },
    { id: 'appearance', title: 'Вигляд', description: 'Тема, архів і Excel' },
    { id: 'company', title: 'Компанія', description: 'Митниця та дані' },
] as const;

const secondary = 'inline-flex min-h-11 items-center rounded-md px-2 text-sm font-semibold text-brand-blue underline underline-offset-4 dark:text-brand-teal focus-visible:outline-2 focus-visible:outline-brand-teal';

export default async function SettingsNavigationPilotPage({ searchParams }: {
    searchParams: Promise<{ section?: string | string[] }>;
}) {
    const scope = settingsNavigationPilotScope(process.env);
    if (!scope) redirect(legacy);
    const session = await auth();
    if (session?.user?.id !== scope.userId) redirect(legacy);

    // A fresh join enforces the current selection and active company access.
    // Neither the URL nor the (possibly stale) active company in the session sets the scope.
    const membership = await db.userCompany.findFirst({
        where: {
            userId: scope.userId, companyId: scope.companyId, role: 'OWNER', isActive: true,
            user: { activeCompanyId: scope.companyId },
            company: { deletedAt: null, isActive: true },
        },
        select: {
            user: { select: { fullName: true, email: true } },
            company: { select: { name: true, edrpou: true, syncSettings: true } },
        },
    }).catch(() => null);
    if (!membership) redirect(legacy);

    const { section } = await searchParams;
    const area = section === 'appearance' || section === 'company' ? section : 'account';
    const { user, company } = membership;
    const settings = company.syncSettings;
    const settingsObject = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : null;

    return (
        <div className="mx-auto max-w-4xl space-y-6">
            <div>
                <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Налаштування</h1>
                <p className="text-slate-500 dark:text-slate-400">Особисті налаштування та правила активної компанії</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
                <p><strong>Пілот навігації.</strong> Тут можна переглянути розділи. Зміни зберігаються лише у звичайних налаштуваннях.</p>
                <Link href={legacy} className={secondary}>До звичайних налаштувань</Link>
            </div>

            <nav aria-label="Розділи налаштувань" className="grid min-w-0 grid-cols-3 gap-2">
                {areas.map(item => (
                    <Link key={item.id} prefetch={false}
                        href={item.id === 'account' ? pilot : `${pilot}?section=${item.id}`}
                        aria-current={area === item.id ? 'page' : undefined}
                        className={`flex min-h-11 min-w-0 flex-col justify-center rounded-lg border px-2 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-teal sm:px-4 ${area === item.id
                            ? 'border-brand-blue bg-blue-50 text-brand-blue dark:border-brand-teal dark:bg-slate-800 dark:text-brand-teal'
                            : 'border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'}`}>
                        <span className="break-words font-semibold">{item.title}</span>
                        <span className="hidden text-xs sm:block">{item.description}</span>
                    </Link>
                ))}
            </nav>

            {area === 'account' && <section aria-label="Акаунт" className="min-w-0 space-y-4">
                <Card><CardHeader><CardTitle>Ваш профіль</CardTitle></CardHeader>
                    <CardContent className="space-y-2 break-words text-sm">
                        <p>Ім’я: <strong>{user.fullName || 'Не вказано'}</strong></p>
                        <p>Електронна пошта для входу: <strong>{user.email}</strong></p>
                    </CardContent>
                </Card>
                <Card><CardHeader><CardTitle>Вхід і безпека</CardTitle>
                    <CardDescription>Google, зміна пароля та керування обліковим записом.</CardDescription></CardHeader>
                    <CardContent><Link href={legacy} className={secondary}>Відкрити налаштування акаунта</Link></CardContent>
                </Card>
            </section>}

            {area === 'appearance' && <section aria-label="Вигляд" className="min-w-0 space-y-4">
                <Card><CardHeader><CardTitle>Інтерфейс</CardTitle>
                    <CardDescription>Тема оформлення, вигляд архіву та кількість записів на сторінці.</CardDescription></CardHeader></Card>
                <Card><CardHeader><CardTitle>Excel і попередній дашборд</CardTitle></CardHeader>
                    <CardContent className="space-y-2 text-sm">
                        <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                            <summary className="cursor-pointer font-semibold">Колонки Excel</summary>
                            <p className="mt-2">Вибір колонок та їхній порядок у наступному експорті.</p>
                        </details>
                        <details className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                            <summary className="cursor-pointer font-semibold">Налаштувати попередній дашборд</summary>
                            <p className="mt-2">Показники й блоки, що відображаються на попередньому дашборді.</p>
                        </details>
                        <Link href={legacy} className={secondary}>Змінити налаштування вигляду</Link>
                    </CardContent>
                </Card>
            </section>}

            {area === 'company' && <section aria-label="Компанія" className="min-w-0 space-y-4">
                <Card><CardHeader><CardTitle>Активна компанія</CardTitle></CardHeader>
                    <CardContent className="space-y-2 break-words text-sm">
                        <p><strong>{company.name}</strong></p>
                        <p>Код: {company.edrpou}</p>
                        <p>Твоя роль: власник</p>
                        <Link href="/dashboard/companies" className={secondary}>Мої компанії</Link>
                    </CardContent>
                </Card>
                <Card><CardHeader><CardTitle>Токен митниці та синхронізація</CardTitle>
                    <CardDescription>Налаштування підключення та завантаження декларацій.</CardDescription></CardHeader>
                    <CardContent className="space-y-2 text-sm">
                        <p>Автоматична синхронізація: <strong>{settingsObject?.autoSyncEnabled === true ? 'увімкнена' : 'вимкнена'}</strong></p>
                        <p>Декларації ЕЕ: <strong>{settingsObject?.showEeDeclarations === true ? 'відображаються' : 'приховані'}</strong></p>
                        <div className="flex flex-wrap gap-1">
                            <Link href="/dashboard/sync" className={secondary}>Стан синхронізації</Link>
                            <Link href={legacy} className={secondary}>Змінити налаштування компанії</Link>
                        </div>
                    </CardContent>
                </Card>
            </section>}
        </div>
    );
}
