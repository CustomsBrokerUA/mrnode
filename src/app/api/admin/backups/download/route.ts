import { handleSimpleBackupDownload } from '@/lib/simple-database-backup/runtime';
import { isNativeBackupForm } from '@/lib/simple-database-backup/controller';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
    const response = await handleSimpleBackupDownload(request);
    if (response.ok || !isNativeBackupForm(request)) return response;
    // Static same-origin page; no request data, password, or database details are reflected.
    const message = response.status === 429 ? 'Забагато спроб. Зачекай до 10 хвилин.' :
        response.status === 403 ? 'Не вдалося підтвердити доступ або пароль.' :
        response.status === 409 ? 'Зараз уже готується інша копія. Спробуй пізніше.' :
        'Не вдалося підготувати копію. Повернись до адмінпанелі й повтори спробу.';
    return new Response(`<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Копію не видано</title></head><body><main><h1>Копію не видано</h1><p>${message}</p><p><a href="/dashboard/admin/backups">До резервних копій</a></p></main></body></html>`, {
        status: response.status,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
            'Referrer-Policy': 'no-referrer' },
    });
}
