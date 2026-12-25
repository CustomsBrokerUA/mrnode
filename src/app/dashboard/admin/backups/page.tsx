import { notFound } from 'next/navigation';
import Link from 'next/link';
import { currentSimpleBackupOwner } from '@/lib/simple-database-backup/runtime';
import { DownloadPanel } from './download-panel';
export const dynamic = 'force-dynamic';
export default async function BackupsPage() {
    if (!await currentSimpleBackupOwner()) notFound();
    return <main className="space-y-4 max-w-3xl">
        <Link className="underline" href="/dashboard/admin">До адміністрування</Link>
        <h1 className="text-2xl font-semibold">Резервна копія бази</h1>
        <DownloadPanel />
        <section className="rounded-lg border p-4 space-y-2">
          <h2 className="text-lg font-semibold">Відновлення</h2>
          <p>Збережи файл і ключ відновлення окремо. Копію перевіряють і відновлюють у нову, ізольовану базу без заміни поточної.</p>
          <p>Перемикання і видалення баз наразі недоступні.</p>
        </section>
    </main>;
}
