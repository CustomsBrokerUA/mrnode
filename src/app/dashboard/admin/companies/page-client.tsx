'use client';
import styles from '../admin-register.module.css';

import { AdminModal } from '../_components/admin-modal';
import { AdminDeleteDialog } from '../_components/admin-delete-dialog';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui';
import { adminAttachUserToCompany, adminSoftDeleteCompany, listCompanyAnomalies } from '@/actions/admin-companies';

type CompanyRole = 'OWNER' | 'MEMBER' | 'VIEWER';

type CompaniesResponse =
  | {
      success: true;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      companies: Array<{
        id: string;
        name: string;
        edrpou: string;
        isActive: boolean;
        deletedAt: string | Date | null;
        createdAt: string | Date;
        updatedAt: string | Date;
        activeUsersCount: number;
        ownersCount: number;
        owners: Array<{
          role: CompanyRole;
          userId: string;
          user: { id: string; email: string; fullName: string | null };
        }>;
        userCompanies: Array<{
          role: CompanyRole;
          userId: string;
          user: { id: string; email: string; fullName: string | null };
        }>;
      }>;
    }
  | { error: string };

export default function AdminCompaniesPageClient({modern=false}:{modern?:boolean}={}) {
  const [query, setQuery] = useState('');
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const [onlyNoUsers, setOnlyNoUsers] = useState(false);
  const [onlyNoOwner, setOnlyNoOwner] = useState(false);
  const [onlyMultiOwner, setOnlyMultiOwner] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize] = useState(50);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Extract<CompaniesResponse, { success: true }> | null>(null);

  const totalPages = useMemo(() => data?.totalPages ?? 1, [data?.totalPages]);

  const [attachOpen, setAttachOpen] = useState(false);
  const [attachCompanyId, setAttachCompanyId] = useState<string | null>(null);
  const [attachUserEmail, setAttachUserEmail] = useState('');
  const [attachRole, setAttachRole] = useState<CompanyRole>('MEMBER');
  const [attachReplaceOwner, setAttachReplaceOwner] = useState(false);
  const [attachSubmitting, setAttachSubmitting] = useState(false);

  const loadCompanies = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const resp = (await listCompanyAnomalies({
        query: query.trim(),
        includeDeleted,
        onlyNoUsers,
        onlyNoOwner,
        onlyMultiOwner,
        page,
        pageSize,
      })) as CompaniesResponse;

      if ((resp as any).success) {
        setData(resp as Extract<CompaniesResponse, { success: true }>);
      } else {
        setData(null);
        setError((resp as any).error || 'Помилка завантаження');
      }
    } catch (e: any) {
      setData(null);
      setError(e?.message || 'Помилка завантаження');
    } finally {
      setLoading(false);
    }
  }, [includeDeleted, onlyMultiOwner, onlyNoOwner, onlyNoUsers, page, pageSize, query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadCompanies();
    }, 250);
    return () => clearTimeout(timer);
  }, [loadCompanies]);

  const handleFilterChange = useCallback((updater: () => void) => {
    updater();
    setPage(1);
  }, []);

  const handlePrev = useCallback(() => {
    setPage((p) => Math.max(1, p - 1));
  }, []);

  const handleNext = useCallback(() => {
    setPage((p) => Math.min(totalPages, p + 1));
  }, [totalPages]);

  const openAttach = useCallback((companyId: string) => {
    setAttachCompanyId(companyId);
    setAttachUserEmail('');
    setAttachRole('MEMBER');
    setAttachReplaceOwner(false);
    setAttachOpen(true);
  }, []);

  const closeAttach = useCallback(() => {
    setAttachOpen(false);
    setAttachCompanyId(null);
  }, []);

  const submitAttach = useCallback(async () => {
    if (!attachCompanyId) return;
    if (!attachUserEmail.trim()) {
      alert('Вкажи email користувача');
      return;
    }

    setAttachSubmitting(true);
    try {
      const resp = await adminAttachUserToCompany({
        companyId: attachCompanyId,
        userEmail: attachUserEmail.trim(),
        role: attachRole,
        replaceOwner: attachRole === 'OWNER' ? attachReplaceOwner : false,
      });

      if ((resp as any).error) {
        alert((resp as any).error);
        return;
      }

      closeAttach();
      await loadCompanies();
    } catch (e: any) {
      alert(e?.message || 'Помилка');
    } finally {
      setAttachSubmitting(false);
    }
  }, [attachCompanyId, attachReplaceOwner, attachRole, attachUserEmail, closeAttach, loadCompanies]);

  const handleDelete = useCallback(
    async (companyId: string) => {
      if (!confirm('Перемістити компанію у видалені? Доступ і синхронізація зупиняться, але архів залишиться в базі.')) return;
      try {
        const resp = await adminSoftDeleteCompany({ companyId });
        if ((resp as any).error) {
          alert((resp as any).error);
          return;
        }
        await loadCompanies();
      } catch (e: any) {
        alert(e?.message || 'Помилка');
      }
    },
    [loadCompanies]
  );

  return (
    <div className={modern?styles.root:"w-full max-w-none space-y-4"}>
      <Card className={modern?styles.surface:undefined}>
        <CardHeader className={modern?styles.surfaceHeader:undefined}>
          <CardTitle>Компанії та доступи</CardTitle>
          <CardDescription>Знайдіть компанію, перевірте доступи та склад власників.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="space-y-2 md:col-span-4">
              <Label htmlFor="q">Пошук (назва/ЄДРПОУ)</Label>
              <Input id="q" value={query} onChange={(e) => handleFilterChange(() => setQuery(e.target.value))} />
            </div>

            <div className="space-y-2 md:col-span-6">
              <Label>Фільтри</Label>
              <div className="flex flex-wrap gap-3 text-sm">
                <label className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={onlyNoUsers}
                    onChange={(e) => handleFilterChange(() => setOnlyNoUsers(e.target.checked))}
                  />
                  Без користувачів
                </label>
                <label className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={onlyNoOwner}
                    onChange={(e) => handleFilterChange(() => setOnlyNoOwner(e.target.checked))}
                  />
                  Без власника
                </label>
                <label className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={onlyMultiOwner}
                    onChange={(e) => handleFilterChange(() => setOnlyMultiOwner(e.target.checked))}
                  />
                  Кілька власників
                </label>
                <label className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={includeDeleted}
                    onChange={(e) => handleFilterChange(() => setIncludeDeleted(e.target.checked))}
                  />
                  Показати видалені
                </label>
              </div>
            </div>

            <div className="space-y-2 md:col-span-2 md:flex md:flex-col md:items-end">
              <Label>Дії</Label>
              <Button variant="outline" onClick={() => loadCompanies()} disabled={loading}>
                Оновити список
              </Button>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
          )}

          <div className="rounded-lg border border-slate-200 dark:border-slate-700">
            <Table role="table" className="block xl:table" aria-label="Компанії">
              <TableHeader role="rowgroup" className="sr-only xl:not-sr-only xl:table-header-group">
                <TableRow role="row" className="block xl:table-row">
                  <TableHead scope="col" role="columnheader">Компанія</TableHead>
                  <TableHead scope="col" role="columnheader">Аномалії</TableHead>
                  <TableHead scope="col" role="columnheader" className="text-right">Користувачі</TableHead>
                  <TableHead scope="col" role="columnheader">Власники</TableHead>
                  <TableHead scope="col" role="columnheader">Статус</TableHead>
                  <TableHead scope="col" role="columnheader" className="text-right">Дії</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup" className="block xl:table-row-group">
                {loading && (
                  <TableRow role="row" className="block xl:table-row">
                    <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4" colSpan={6}>Завантаження…</TableCell>
                  </TableRow>
                )}

                {!loading && data?.companies?.length === 0 && (
                  <TableRow role="row" className="block xl:table-row">
                    <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4" colSpan={6}>Нічого не знайдено</TableCell>
                  </TableRow>
                )}

                {!loading &&
                  data?.companies?.map((c) => (
                    <TableRow role="row" className="block p-2 xl:table-row xl:p-0" key={c.id}>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4">
                        <div className="space-y-0.5">
                          <div className="font-medium">{c.name}</div>
                          <div className="text-xs text-slate-500">{c.edrpou}</div>
                          
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4">
                        <div className="flex flex-wrap gap-2">
                          {c.activeUsersCount === 0 && (
                            <span className="rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700">
                              Без користувачів
                            </span>
                          )}
                          {c.ownersCount === 0 && (
                            <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-800">
                              Без власника
                            </span>
                          )}
                          {c.ownersCount > 1 && (
                            <span className="rounded-md border border-slate-300 bg-slate-100 px-2 py-1 text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
                              Кілька власників
                            </span>
                          )}
                          {c.activeUsersCount > 0 && c.ownersCount === 1 && (
                            <span className="rounded-md border border-green-200 bg-green-50 px-2 py-1 text-xs text-green-800">
                              Є власник
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4 text-sm xl:text-right"><span className="xl:hidden">Активних користувачів: </span>{c.activeUsersCount}</TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4 text-sm">
                        <div className="space-y-1">
                          <div><span className="xl:hidden">Власників: </span>{c.ownersCount}</div>
                          {c.ownersCount > 0 && (
                            <div className="text-xs text-slate-600">
                              {c.owners.map((o) => o.user.email).join(', ')}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4 text-xs text-slate-600">
                        <div className={c.deletedAt ? 'text-slate-400' : 'text-slate-700'}>{c.deletedAt ? 'У видалених' : 'Активна'}</div>
                        <div className="text-[11px] text-slate-400">Створено: {new Date(c.createdAt).toLocaleString('uk-UA')}</div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere xl:table-cell xl:p-4 xl:text-right">
                        <div className="flex flex-wrap gap-2 xl:justify-end">
                          <Button variant="outline" onClick={() => openAttach(c.id)} disabled={Boolean(c.deletedAt)}>
                            Привʼязати
                          </Button>
                          <Button
                            variant="outline"
                            className="border-red-300 text-red-700 hover:bg-red-50"
                            onClick={() => handleDelete(c.id)}
                            disabled={Boolean(c.deletedAt)}
                          >
                            У видалені
                          </Button>
                          {c.deletedAt && <AdminDeleteDialog kind="company" id={c.id} onDeleted={loadCompanies} />}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
        <CardFooter className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm text-slate-600">
            {data ? (
              <span>
                Всього: <span className="font-medium">{data.total}</span>. Сторінка{' '}
                <span className="font-medium">{data.page}</span> /{' '}
                <span className="font-medium">{data.totalPages}</span>
              </span>
            ) : (
              <span />
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={handlePrev} disabled={loading || page <= 1}>
              Назад
            </Button>
            <Button variant="outline" onClick={handleNext} disabled={loading || page >= totalPages}>
              Далі
            </Button>
          </div>
        </CardFooter>
      </Card>

      <AdminModal open={attachOpen} onDismiss={closeAttach} busy={attachSubmitting} title="Надати користувачу доступ">
          <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">Зміна ролі не перемикає вибрану компанію.</p>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" value={attachUserEmail} onChange={(e) => setAttachUserEmail(e.target.value)} />
            </div>

            <div className="space-y-2">
              <Label htmlFor="role">Роль</Label>
              <select
                id="role"
                value={attachRole}
                onChange={(e) => setAttachRole(e.target.value as CompanyRole)}
                className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal/50"
              >
                <option value="OWNER">Власник</option>
                <option value="MEMBER">Учасник</option>
                <option value="VIEWER">Переглядач</option>
              </select>
            </div>

            {attachRole === 'OWNER' && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={attachReplaceOwner}
                  onChange={(e) => setAttachReplaceOwner(e.target.checked)}
                />
                Замінити поточних власників (їхня роль зміниться на «Учасник»)
              </label>
            )}
          </div>

          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={closeAttach} disabled={attachSubmitting}>
              Скасувати
            </Button>
            <Button onClick={submitAttach} disabled={attachSubmitting}>
              {attachSubmitting ? 'Зберігаю…' : 'Зберегти доступ'}
            </Button>
          </div>
      </AdminModal>
    </div>
  );
}
