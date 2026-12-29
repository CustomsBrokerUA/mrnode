'use client';
import styles from '../admin-register.module.css';

import { AdminModal } from '../_components/admin-modal';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Input, Label, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui';
import { cancelSyncJobById, getSyncJobErrors, listSyncJobs } from '@/actions/admin-sync';

type SyncJobStatus = 'processing' | 'completed' | 'cancelled' | 'error';

const statusLabels: Record<SyncJobStatus, string> = {'processing': 'В обробці', 'completed': 'Завершено', 'cancelled': 'Скасовано', 'error': 'Помилка'};

type JobsResponse =
  | {
      success: true;
      page: number;
      pageSize: number;
      total: number;
      totalPages: number;
      jobs: Array<{
        id: string;
        status: SyncJobStatus;
        companyId: string;
        company: { id: string; name: string; edrpou: string };
        totalChunks60_1: number;
        completedChunks60_1: number;
        totalGuids: number;
        completed61_1: number;
        dateFrom: string | Date;
        dateTo: string | Date;
        errorMessage: string | null;
        cancelledAt: string | Date | null;
        createdAt: string | Date;
        updatedAt: string | Date;
        errorsCount: number;
      }>;
    }
  | { error: string };

type ErrorsResponse =
  | {
      success: true;
      errors: Array<{
        id: string;
        chunkNumber: number;
        dateFrom: string | Date;
        dateTo: string | Date;
        errorMessage: string;
        errorCode: string | null;
        retryAttempts: number;
        isRetried: boolean;
        createdAt: string | Date;
      }>;
    }
  | { error: string };

export default function AdminSyncPageClient({modern=false}:{modern?:boolean}={}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | SyncJobStatus>('all');
  const [createdFrom, setCreatedFrom] = useState('');
  const [createdTo, setCreatedTo] = useState('');

  const [page, setPage] = useState(1);
  const [pageSize] = useState(50);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Extract<JobsResponse, { success: true }> | null>(null);

  const totalPages = useMemo(() => data?.totalPages ?? 1, [data?.totalPages]);

  const [errorsOpen, setErrorsOpen] = useState(false);
  const [errorsJobId, setErrorsJobId] = useState<string | null>(null);
  const [errorsLoading, setErrorsLoading] = useState(false);
  const [errorsError, setErrorsError] = useState<string | null>(null);
  const [errorsData, setErrorsData] = useState<Extract<ErrorsResponse, { success: true }> | null>(null);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = (await listSyncJobs({
        query: query.trim(),
        status,
        createdFrom: createdFrom || undefined,
        createdTo: createdTo || undefined,
        page,
        pageSize,
      })) as JobsResponse;

      if ((resp as any).success) {
        setData(resp as Extract<JobsResponse, { success: true }>);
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
  }, [createdFrom, createdTo, page, pageSize, query, status]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadJobs();
    }, 250);
    return () => clearTimeout(timer);
  }, [loadJobs]);

  const openErrors = useCallback(async (jobId: string) => {
    setErrorsOpen(true);
    setErrorsJobId(jobId);
    setErrorsLoading(true);
    setErrorsError(null);
    setErrorsData(null);

    try {
      const resp = (await getSyncJobErrors({ jobId })) as ErrorsResponse;
      if ((resp as any).success) {
        setErrorsData(resp as Extract<ErrorsResponse, { success: true }>);
      } else {
        setErrorsError((resp as any).error || 'Помилка завантаження помилок');
      }
    } catch (e: any) {
      setErrorsError(e?.message || 'Помилка завантаження помилок');
    } finally {
      setErrorsLoading(false);
    }
  }, []);

  const closeErrors = useCallback(() => {
    setErrorsOpen(false);
    setErrorsJobId(null);
    setErrorsError(null);
    setErrorsData(null);
  }, []);

  const handlePrev = useCallback(() => {
    setPage((p) => Math.max(1, p - 1));
  }, []);

  const handleNext = useCallback(() => {
    setPage((p) => Math.min(totalPages, p + 1));
  }, [totalPages]);

  const handleFilterChange = useCallback((updater: () => void) => {
    updater();
    setPage(1);
  }, []);

  const handleCancel = useCallback(
    async (jobId: string) => {
      if (!confirm('Скасувати це завдання синхронізації?')) return;

      try {
        const resp = await cancelSyncJobById({ jobId });
        if ((resp as any).error) {
          alert((resp as any).error);
          return;
        }
        await loadJobs();
      } catch (e: any) {
        alert(e?.message || 'Помилка скасування');
      }
    },
    [loadJobs]
  );

  const getStageInfoFromErrorMessage = useCallback((message: string | null) => {
    if (!message || !message.includes('STAGE:')) return null;
    const stageMatch = message.match(/STAGE:(\d+):([^|]+)/);
    if (!stageMatch) return null;

    const nextMatch = message.match(/NEXT:(\d+)/);
    const isCompleted = message.includes('COMPLETED');

    return {
      stage: parseInt(stageMatch[1], 10),
      stageName: stageMatch[2],
      nextStage: nextMatch ? parseInt(nextMatch[1], 10) : undefined,
      isCompleted,
    };
  }, []);

  return (
    <div className={modern?styles.root:"w-full max-w-none space-y-4"}>
      <Card className={modern?styles.surface:undefined}>
        <CardHeader className={modern?styles.surfaceHeader:undefined}>
          <CardTitle>Журнал завдань синхронізації</CardTitle>
          <CardDescription>Окремі завдання синхронізації та їхні помилки. Стан планових перевірок показано вище.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="space-y-2">
              <Label htmlFor="q">Компанія (назва/ЄДРПОУ)</Label>
              <Input
                id="q"
                value={query}
                onChange={(e) => handleFilterChange(() => setQuery(e.target.value))}
                placeholder="ТОВ ... або 12345678"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="status">Статус</Label>
              <select
                id="status"
                value={status}
                onChange={(e) => handleFilterChange(() => setStatus(e.target.value as any))}
                className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-teal/50"
              >
                <option value="all">Всі</option>
                <option value="processing">В обробці</option>
                <option value="completed">Завершено</option>
                <option value="cancelled">Скасовано</option>
                <option value="error">Помилка</option>
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="from">Дата (від)</Label>
              <Input
                id="from"
                type="date"
                value={createdFrom}
                onChange={(e) => handleFilterChange(() => setCreatedFrom(e.target.value))}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="to">Дата (до)</Label>
              <Input
                id="to"
                type="date"
                value={createdTo}
                onChange={(e) => handleFilterChange(() => setCreatedTo(e.target.value))}
              />
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
          )}

          <div className="rounded-lg border border-slate-200 dark:border-slate-700">
            <Table role="table" className="block lg:table" aria-label="Завдання синхронізації">
              <TableHeader role="rowgroup" className="sr-only lg:not-sr-only lg:table-header-group">
                <TableRow role="row" className="block lg:table-row">
                  <TableHead scope="col" role="columnheader">Статус</TableHead>
                  <TableHead scope="col" role="columnheader">Компанія</TableHead>
                  <TableHead scope="col" role="columnheader">Період</TableHead>
                  <TableHead scope="col" role="columnheader">Прогрес</TableHead>
                  <TableHead scope="col" role="columnheader">Помилки</TableHead>
                  <TableHead scope="col" role="columnheader" className="text-right">Дії</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup" className="block lg:table-row-group">
                {loading && (
                  <TableRow role="row" className="block lg:table-row">
                    <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4" colSpan={6}>Завантаження…</TableCell>
                  </TableRow>
                )}

                {!loading && data?.jobs?.length === 0 && (
                  <TableRow role="row" className="block lg:table-row">
                    <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4" colSpan={6}>Нічого не знайдено</TableCell>
                  </TableRow>
                )}

                {!loading &&
                  data?.jobs?.map((j) => (
                    <TableRow role="row" className="block p-2 lg:table-row lg:p-0" key={j.id}>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 font-medium">{statusLabels[j.status]}</TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4">
                        <div className="space-y-0.5">
                          <div className="font-medium">{j.company?.name}</div>
                          <div className="text-xs text-slate-500">{j.company?.edrpou}</div>
                          
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs text-slate-600">
                        <div>
                          {new Date(j.dateFrom).toLocaleDateString('uk-UA')} → {new Date(j.dateTo).toLocaleDateString('uk-UA')}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Створено: {new Date(j.createdAt).toLocaleString('uk-UA')}
                        </div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs">
                        <div>60.1: {j.completedChunks60_1}/{j.totalChunks60_1}</div>
                        <div>61.1: {j.completed61_1}/{j.totalGuids}</div>
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4">
                        <div className="flex items-center gap-2">
                          <div className="text-sm"><span className="lg:hidden">Помилки: </span>{j.errorsCount}</div>
                          <Button
                            variant="outline"
                            onClick={() => openErrors(j.id)}
                            disabled={j.errorsCount <= 0}
                          >
                            Деталі
                          </Button>
                        </div>
                        {(() => {
                          const stageInfo = getStageInfoFromErrorMessage(j.errorMessage);
                          if (stageInfo) {
                            return (
                              <div className="mt-2 text-xs text-slate-600">
                                STAGE:{stageInfo.stage}:{stageInfo.stageName}
                                {stageInfo.isCompleted ? ' | COMPLETED' : ''}
                                {stageInfo.nextStage ? ` | NEXT:${stageInfo.nextStage}` : ''}
                              </div>
                            );
                          }

                          if (!j.errorMessage) return null;

                          return <div className="mt-2 text-xs text-red-700 line-clamp-2">{j.errorMessage}</div>;
                        })()}
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-right">
                        <div className="flex flex-wrap gap-2 lg:justify-end">
                          <Button
                            variant="outline"
                            className="border-red-300 text-red-700 hover:bg-red-50"
                            onClick={() => handleCancel(j.id)}
                            disabled={j.status !== 'processing'}
                          >
                            Скасувати завдання
                          </Button>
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
            <Button variant="outline" onClick={() => loadJobs()} disabled={loading}>
              Оновити список
            </Button>
            <Button variant="outline" onClick={handlePrev} disabled={loading || page <= 1}>
              Назад
            </Button>
            <Button variant="outline" onClick={handleNext} disabled={loading || page >= totalPages}>
              Далі
            </Button>
          </div>
        </CardFooter>
      </Card>

      <AdminModal open={errorsOpen} onDismiss={closeErrors} title="Помилки завдання" wide>
          {errorsJobId && <p className="mb-4 text-xs text-slate-600 wrap-anywhere dark:text-slate-300">Ідентифікатор завдання: {errorsJobId}</p>}
          {errorsLoading && <div>Завантаження…</div>}
          {errorsError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{errorsError}</div>
          )}

          {!errorsLoading && errorsData && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700">
              <Table role="table" className="block lg:table" aria-label="Помилки завдання">
                <TableHeader role="rowgroup" className="sr-only lg:not-sr-only lg:table-header-group">
                  <TableRow role="row" className="block lg:table-row">
                    <TableHead scope="col" role="columnheader">#</TableHead>
                    <TableHead scope="col" role="columnheader">Період</TableHead>
                    <TableHead scope="col" role="columnheader">Код</TableHead>
                    <TableHead scope="col" role="columnheader">Повтори</TableHead>
                    <TableHead scope="col" role="columnheader">Повідомлення</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody role="rowgroup" className="block lg:table-row-group">
                  {errorsData.errors.length === 0 && (
                    <TableRow role="row" className="block lg:table-row">
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4" colSpan={5}>Немає помилок</TableCell>
                    </TableRow>
                  )}
                  {errorsData.errors.map((e) => (
                    <TableRow role="row" className="block p-2 lg:table-row lg:p-0" key={e.id}>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4"><span className="lg:hidden">Частина № </span>{e.chunkNumber}</TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs text-slate-600">
                        {new Date(e.dateFrom).toLocaleDateString('uk-UA')} → {new Date(e.dateTo).toLocaleDateString('uk-UA')}
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs"><span className="lg:hidden">Код: </span>{e.errorCode || '—'}</TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs">
                        <span className="lg:hidden">Повтори: </span>{e.retryAttempts} / {e.isRetried ? 'виконано' : '—'}
                      </TableCell>
                      <TableCell role="cell" className="block min-w-0 px-3 py-2 wrap-anywhere lg:table-cell lg:p-4 text-xs whitespace-pre-wrap">{e.errorMessage}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <div className="mt-4 flex justify-end">
            <Button variant="outline" onClick={closeErrors}>
              Закрити
            </Button>
          </div>
      </AdminModal>
    </div>
  );
}
