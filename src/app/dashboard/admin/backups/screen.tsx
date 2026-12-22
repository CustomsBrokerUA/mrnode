import type { RegistryView } from '@/lib/admin-database-backup/control-registry';
import { BackupActionPanel, type BackupPanelAdapter } from './action-panel';
import { DatabaseInventory } from './database-inventory';
import {RuntimeRestoreStagePanel} from './runtime-restore-stage-panel';
import type {RestorePendingStatus} from '@/lib/admin-database-backup/runtime-restore-status';
import {RuntimeManagementPanel} from './runtime-management-panel';
import {RuntimeSwitchPanel} from './runtime-switch-panel';
import {RuntimeRestoreVerifyPanel} from './runtime-restore-verify-panel';
import {RuntimeDownloadPanel} from './runtime-download-panel';

const phases = {
    freeze: 'Зупинення записів у попередню базу',
    'activate-target': 'Підготовка нового підключення',
    'verify-target': 'Перевірка нового підключення',
    'open-target': 'Перевірка відкриття записів у нову базу',
    rollback: 'Підготовка до повернення',
    'verify-original': 'Перевірка попереднього підключення',
    'open-original': 'Перевірка відкриття записів у попередню базу',
    done: 'Перемикання завершено',
    'rolled-back': 'Попереднє підключення відновлено',
    'needs-recovery': 'Потрібна перевірка перед відновленням',
} as const;

const pendingText:Record<Exclude<RestorePendingStatus,'idle'>,string>={
    reserved:'Запит відновлення зарезервовано. Не починай інше відновлення до звірки оператором.',
    provisioning:'Окрема база готується. Не запускай підготовку повторно.',
    'plan-issued':'Тимчасовий план видано. Виконай локальне відновлення, після чого оператор перевірить окрему базу.',
    expired:'Строк тимчасового плану минув. Потрібно перевірити стан окремої бази перед новою спробою.',
    unavailable:'Стан відновлення не підтверджено. Нове відновлення тимчасово недоступне.',
};
export function DatabaseBackupScreen({ inventory, fixtureAdapter, downloadIntent, uploadIntent, restoreStatus }: { inventory: RegistryView | null; fixtureAdapter?: BackupPanelAdapter; downloadIntent?: {kind:'download';activeDatabaseId:string;catalogRevision:number}|null; uploadIntent?:{catalogRevision:number;prepareEnabled?:boolean;verifyEnabled?:boolean;switchEnabled?:boolean;managementEnabled?:boolean}|null; restoreStatus?:RestorePendingStatus }) {
    return (
        <section className="w-full min-w-0 max-w-5xl space-y-5">
            <header className="space-y-2">
                <a className="inline-flex min-h-11 items-center rounded-md border px-3 focus-visible:ring-2" href="/dashboard/admin">
                    До адмінпанелі
                </a>
                <h1 className="text-2xl font-semibold">Резервні копії та бази</h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    Відновлення створює окрему базу. Поточна база не замінюється під час завантаження файла.
                </p>
            </header>
            {!fixtureAdapter && !downloadIntent && <aside role="status" className="rounded-lg border p-4">
                <p className="font-medium">Лише перегляд</p>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    Завантаження, перемикання та видалення тут ще недоступні. Цей екран не змінює дані.
                </p>
            </aside>}
            {!fixtureAdapter && downloadIntent && !inventory?.operation && <RuntimeDownloadPanel intent={downloadIntent}/>}
            {!fixtureAdapter && restoreStatus && restoreStatus!=='idle' && <aside role="status" className="rounded-lg border p-4">{pendingText[restoreStatus]}</aside>}
            {!fixtureAdapter && uploadIntent && !inventory?.operation && (!uploadIntent.prepareEnabled||restoreStatus==='idle') && !inventory?.catalog.entries.some(e=>e.state==='deleting'||e.state==='restoring') && <RuntimeRestoreStagePanel catalogRevision={uploadIntent.catalogRevision} prepareEnabled={uploadIntent.prepareEnabled}/>}
            {!fixtureAdapter && uploadIntent?.verifyEnabled && !inventory?.operation && (restoreStatus==='plan-issued'||restoreStatus==='expired') && <RuntimeRestoreVerifyPanel catalogRevision={uploadIntent.catalogRevision}/>}
            {!fixtureAdapter && uploadIntent?.switchEnabled && inventory && !inventory.operation && restoreStatus==='idle' && !inventory.catalog.entries.some(e=>e.state==='deleting'||e.state==='restoring') && <RuntimeSwitchPanel catalog={inventory.catalog}/>}
            {!fixtureAdapter && uploadIntent?.managementEnabled && inventory && !inventory.operation && restoreStatus==='idle' && <RuntimeManagementPanel catalog={inventory.catalog}/>}
            {inventory?.operation && (
                <aside role="status" className="space-y-1 rounded-lg border p-4">
                    <p className="font-medium">{phases[inventory.operation.state.phase]}</p>
                    <p className="text-sm">{inventory.operation.state.phase === 'needs-recovery'
                        ? 'Спочатку потрібно перевірити, чи не з’явилися нові записи. Наступне перемикання заблоковане.'
                        : 'Реєстр ще не підтвердив завершення операції.'}</p>
                </aside>
            )}
            {inventory && fixtureAdapter && !inventory.operation ? <BackupActionPanel initialCatalog={inventory.catalog} adapter={fixtureAdapter} />
                : inventory ? <DatabaseInventory catalog={inventory.catalog} />
                : <p role="status" className="rounded-lg border p-4">Не вдалося підтвердити перелік баз. Перезавантаж сторінку пізніше.</p>}
            <section aria-labelledby="recovery-steps" className="space-y-2">
                <h2 id="recovery-steps" className="text-xl font-semibold">Як працюватиме відновлення</h2>
                <details className="rounded-lg border p-4">
                    <summary className="cursor-pointer rounded focus-visible:ring-2">Зберегти копію на комп’ютер</summary>
                    <p className="mt-2 text-sm">У копію входить вміст бази. Файл зашифровано; ключ для відновлення зберігається окремо.</p>
                </details>
                <details className="rounded-lg border p-4">
                    <summary className="cursor-pointer rounded focus-visible:ring-2">Відновити з файла</summary>
                    <p className="mt-2 text-sm">Спочатку перевіряється файл, після чого створюється окрема база. MRNode продовжує працювати зі старою, доки ти не підтвердиш перемикання.</p>
                </details>
            </section>
        </section>
    );
}
