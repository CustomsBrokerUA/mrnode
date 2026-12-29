'use client';

import { AdminDeleteDialog } from './_components/admin-delete-dialog';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Input, Label } from '@/components/ui';
import styles from './admin-register.module.css';
import { adminSetUserActiveCompany, adminSetUserCompanyAccess, attachCompanyToUser, listUsersWithCompanies } from '@/actions/admin';

type Result =
  | { ok: true; userEmail: string; company: { id: string; name: string; edrpou: string } }
  | { ok: false; error: string };

type UsersResponse =
  | {
      success: true;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      users: Array<{
        id: string;
        email: string;
        isDemoAccount: boolean;
        canDeleteAccount: boolean;
        fullName: string | null;
        activeCompanyId: string | null;
        createdAt: string | Date;
        companies: Array<{
          role: string;
          isActive: boolean;
          companyId: string;
          company: { id: string; name: string; edrpou: string };
        }>;
      }>;
    }
  | { error: string };

export default function AdminPageClient({ canViewBackups = false, mobileCabinetRollout = false }: { canViewBackups?: boolean; mobileCabinetRollout?: boolean }) {
  const [userEmail, setUserEmail] = useState('');
  const [companyEdrpou, setCompanyEdrpou] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  const [usersQuery, setUsersQuery] = useState('');
  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize] = useState(50);
  const [usersRefreshVersion, setUsersRefreshVersion] = useState(0);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessStatus, setAccessStatus] = useState<{ error?: string; message?: string } | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [usersData, setUsersData] = useState<Extract<UsersResponse, { success: true }> | null>(null);

  const usersTotalPages = usersData?.totalPages ?? 1;
  const refreshUsers = useCallback(() => setUsersRefreshVersion((version) => version + 1), []);

  const handleSubmit = useCallback(async () => {
    setIsSubmitting(true);
    setResult(null);
    try {
      const resp = await attachCompanyToUser({
        userEmail: userEmail.trim(),
        companyEdrpou: companyEdrpou.trim(),
      });

      if ('success' in resp && resp.success) {
        setResult({ ok: true, userEmail: resp.userEmail, company: resp.company });
        refreshUsers();
      } else {
        setResult({
          ok: false,
          error: ('error' in resp ? resp.error : undefined) || 'Не вдалося надати доступ.',
        });
      }
    } catch (e: any) {
      setResult({ ok: false, error: e?.message || 'Помилка' });
    } finally {
      setIsSubmitting(false);
    }
  }, [companyEdrpou, userEmail, refreshUsers]);

  useEffect(() => {
    let cancelled = false;
    setUsersLoading(true);
    setUsersError(null);

    const timer = setTimeout(() => {
      (async () => {
        try {
          const resp = (await listUsersWithCompanies({
            query: usersQuery.trim(),
            page: usersPage,
            pageSize: usersPageSize,
          })) as UsersResponse;

          if (cancelled) return;

          if ((resp as any).success) {
            setUsersData(resp as Extract<UsersResponse, { success: true }>);
          } else {
            setUsersData(null);
            setUsersError((resp as any).error || 'Помилка завантаження');
          }
        } catch (e: any) {
          if (cancelled) return;
          setUsersData(null);
          setUsersError(e?.message || 'Помилка завантаження');
        } finally {
          if (!cancelled) setUsersLoading(false);
        }
      })();
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usersPage, usersPageSize, usersQuery, usersRefreshVersion]);

  const handleUsersPrev = useCallback(() => {
    setUsersPage((p) => Math.max(1, p - 1));
  }, []);

  const handleUsersNext = useCallback(() => {
    setUsersPage((p) => Math.min(usersTotalPages, p + 1));
  }, [usersTotalPages]);

  const handleUsersSearchChange = useCallback((value: string) => {
    setUsersQuery(value);
    setUsersPage(1);
  }, []);

  async function changeCompany(userId: string, companyId: string, description: string, action: 'select' | 'grant' | 'revoke') {
    const wording = {
      select: 'Змінити вибрану компанію (доступи не зміняться)',
      grant: 'Увімкнути доступ до компанії',
      revoke: 'Вимкнути доступ до компанії',
    }[action];
    if (!confirm(`${wording}?
${description}`)) return;

    setAccessStatus(null);
    setAccessBusy(true);
    try {
      const response = action === 'select'
        ? await adminSetUserActiveCompany({ userId, companyId })
        : await adminSetUserCompanyAccess({ userId, companyId, isActive: action === 'grant' });
      if ('error' in response && response.error) setAccessStatus({ error: response.error });
      else {
        setAccessStatus({ message: action === 'select' ? 'Вибрану компанію змінено. Доступи не змінено.'
          : action === 'grant' ? 'Доступ увімкнено.' : 'Доступ вимкнено.' });
        refreshUsers();
      }
    } catch {
      setAccessStatus({ error: 'Не вдалося зберегти зміни. Онови список і перевір стан доступу.' });
    } finally {
      setAccessBusy(false);
    }
  }

  return (
    <div className={mobileCabinetRollout ? styles.root : "w-full max-w-none space-y-4"} role={mobileCabinetRollout ? "region" : undefined} aria-label={mobileCabinetRollout ? "Адміністрування MRNode" : undefined}>
      {mobileCabinetRollout && <header className={styles.header}>
        <p className={styles.kicker}>Робочий реєстр</p><h1 className={styles.title}>Адміністрування</h1>
        <p className={styles.description}>Компанії, користувачі, журнали та резервні копії</p>
      </header>}
      <Card className={mobileCabinetRollout ? styles.surface : undefined}>
        <CardHeader className={mobileCabinetRollout ? styles.surfaceHeader : undefined}>
          <CardTitle>{mobileCabinetRollout ? 'Розділи адмінпанелі' : 'Адміністрування'}</CardTitle>
        </CardHeader>
        <CardContent className={mobileCabinetRollout ? styles.nav : "flex flex-wrap gap-2"} role={mobileCabinetRollout ? "navigation" : undefined} aria-label={mobileCabinetRollout ? "Розділи адміністрування" : undefined}>
          <a href="/dashboard/admin/sync" className={mobileCabinetRollout ? styles.navLink : "inline-flex min-h-10 items-center rounded-md border border-slate-200 px-4 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-teal dark:border-slate-700 dark:hover:bg-slate-800"}>
            Синхронізація
          </a>
          <a href="/dashboard/admin/companies" className={mobileCabinetRollout ? styles.navLink : "inline-flex min-h-10 items-center rounded-md border border-slate-200 px-4 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-teal dark:border-slate-700 dark:hover:bg-slate-800"}>
            Компанії
          </a>
          <a href="/dashboard/admin/journal" className={mobileCabinetRollout ? styles.navLink : "inline-flex min-h-10 items-center rounded-md border border-slate-200 px-4 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-teal dark:border-slate-700 dark:hover:bg-slate-800"}>
            Журнал адміндій
          </a>
          {canViewBackups && <a href="/dashboard/admin/backups" className={mobileCabinetRollout ? styles.navLink : "inline-flex min-h-10 items-center rounded-md border border-slate-200 px-4 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-teal dark:border-slate-700 dark:hover:bg-slate-800"}>Резервні копії та бази</a>}
        </CardContent>
      </Card>

      <Card className={mobileCabinetRollout ? styles.surface : undefined}>
        <CardHeader className={mobileCabinetRollout ? styles.surfaceHeader : undefined}>
          <CardTitle>Надати доступ до компанії</CardTitle>
          <CardDescription>
            Новий доступ додається з роллю «Учасник». Чинна роль і вибрана компанія не змінюються.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="userEmail">Email користувача</Label>
              <Input
                id="userEmail"
                type="email"
                value={userEmail}
                onChange={(e) => setUserEmail(e.target.value)}
                placeholder="user@example.com"
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="companyEdrpou">Код компанії</Label>
              <Input
                id="companyEdrpou"
                inputMode="numeric"
                value={companyEdrpou}
                onChange={(e) => setCompanyEdrpou(e.target.value)}
                placeholder="12345678"
                autoComplete="off"
              />
            </div>
          </div>

          {result && result.ok && (
            <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
              Доступ є. Користувач: <span className="font-medium">{result.userEmail}</span>. Компанія:{' '}
              <span className="font-medium">{result.company.name}</span> ({result.company.edrpou}). Вибрану компанію не змінено.
            </div>
          )}

          {result && !result.ok && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
              {result.error}
            </div>
          )}
        </CardContent>
        <CardFooter>
          <Button onClick={handleSubmit} disabled={isSubmitting || accessBusy || !userEmail.trim() || !companyEdrpou.trim()}>
            {isSubmitting ? 'Виконую…' : 'Надати доступ'}
          </Button>
        </CardFooter>
      </Card>

      <Card className={mobileCabinetRollout ? styles.surface : undefined}>
        <CardHeader className={mobileCabinetRollout ? styles.surfaceHeader : undefined}>
          <CardTitle>Користувачі</CardTitle>
          <CardDescription>
            Тут можна змінити доступ або вибрану компанію. Це різні дії.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="usersQuery">Пошук</Label>
            <Input
              id="usersQuery"
              value={usersQuery}
              onChange={(e) => handleUsersSearchChange(e.target.value)}
              placeholder="andrii@... або ПІБ"
            />
          </div>

          {usersError && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
              {usersError}
            </div>
          )}

          {accessStatus?.error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{accessStatus.error}</p>}
          {accessStatus?.message && <p role="status" className="text-sm">{accessStatus.message}</p>}
          {usersLoading && <p role="status">Завантаження…</p>}
          {!usersLoading && usersData?.users.length === 0 && <p>Нічого не знайдено</p>}
          {!usersLoading && usersData?.users.map((user) => {
            const selected = user.companies.find((entry) => entry.companyId === user.activeCompanyId && entry.isActive);
            return (
              <article key={user.id} className={mobileCabinetRollout ? styles.userCard : "min-w-0 space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700 sm:p-4"}>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 break-words">
                    <h3 className="font-semibold">{user.fullName || user.email}</h3>
                    {user.fullName && <p className="text-sm text-slate-600 dark:text-slate-300">{user.email}</p>}
                    <p className="mt-1 text-sm">Вибрана компанія: {selected?.company.name ?? 'Не вибрано'}</p>
                    {user.isDemoAccount && <p className="text-sm text-slate-600 dark:text-slate-300">Публічне демо: додавання та ввімкнення доступу заблоковане.</p>}
                  </div>
                  {user.canDeleteAccount && <AdminDeleteDialog kind="user" id={user.id} onDeleted={async () => refreshUsers()} />}
                </div>

                {user.companies.length === 0 && <p className="text-sm text-slate-600 dark:text-slate-300">Компаній немає.</p>}
                {user.companies.length > 0 && (
                  <ul className="grid min-w-0 gap-2 lg:grid-cols-2">
                    {user.companies.map((entry) => {
                      const description = `${user.email}
${entry.company.name} (${entry.company.edrpou})`;
                      const role = ({ OWNER: 'Власник', MEMBER: 'Учасник', VIEWER: 'Переглядач' } as Record<string, string>)[entry.role] ?? entry.role;
                      const isSelected = selected?.companyId === entry.companyId;
                      return (
                        <li key={entry.companyId} className={mobileCabinetRollout ? styles.accessCard : "min-w-0 space-y-2 rounded-md border border-slate-200 p-3 dark:border-slate-700"}>
                          <div className="break-words text-sm">
                            <p className="font-medium">{entry.company.name}</p>
                            <p className="text-slate-600 dark:text-slate-300">{entry.company.edrpou} · {role}</p>
                            <p>{entry.isActive ? 'Доступ увімкнено' : 'Доступ вимкнено'}{isSelected ? ' · Вибрана зараз' : ''}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {entry.isActive && !isSelected && !user.isDemoAccount && (
                              <Button type="button" variant="outline" className="min-h-10 max-w-full whitespace-normal"
                                disabled={accessBusy || isSubmitting}
                                onClick={() => changeCompany(user.id, entry.companyId, description, 'select')}>
                                Вибрати компанію
                              </Button>
                            )}
                            {(entry.isActive || !user.isDemoAccount) && (
                              <Button type="button" variant="outline" className="min-h-10 max-w-full whitespace-normal"
                                disabled={accessBusy || isSubmitting}
                                onClick={() => changeCompany(user.id, entry.companyId, description, entry.isActive ? 'revoke' : 'grant')}>
                                {entry.isActive ? 'Вимкнути доступ' : 'Увімкнути доступ'}
                              </Button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </article>
            );
          })}
        </CardContent>
        <CardFooter className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm text-slate-600">
            {usersData ? (
              <span>
                Всього: <span className="font-medium">{usersData.total}</span>. Сторінка{' '}
                <span className="font-medium">{usersData.page}</span> /{' '}
                <span className="font-medium">{usersData.totalPages}</span>
              </span>
            ) : (
              <span />
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={handleUsersPrev} disabled={usersLoading || usersPage <= 1}>
              Назад
            </Button>
            <Button variant="outline" onClick={handleUsersNext} disabled={usersLoading || usersPage >= usersTotalPages}>
              Далі
            </Button>
          </div>
        </CardFooter>
      </Card>
    </div>
  );
}
