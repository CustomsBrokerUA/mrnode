import {notFound} from 'next/navigation';
import {createPublicKey} from 'node:crypto';
import {currentSimpleBackupOwner} from '@/lib/simple-database-backup/runtime';
import {staticBackupConfig} from '@/lib/simple-database-backup/config';
import {AdminBackLink} from '../_components/admin-back-link';
import {LocalManagerPanel} from './local-manager-panel';
export const dynamic='force-dynamic';
export default async function BackupsPage(){
    if(!await currentSimpleBackupOwner())notFound();
    const config=staticBackupConfig(process.env,process.env.DATABASE_URL);
    const signerSpki=config?createPublicKey(config.exportConfig.signingKey).export({type:'spki',format:'der'}).toString('base64'):null;
    return <section className="w-full min-w-0 max-w-6xl space-y-5">
        <header className="space-y-2"><AdminBackLink/><h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Резервні копії та бази</h1><p className="text-sm text-slate-600 dark:text-slate-300">Збереження, відновлення та керування окремими базами MRNode.</p></header>
        <LocalManagerPanel enabled={process.env.MRNODE_LOCAL_DATABASE_MANAGER==='1'} signerSpki={signerSpki}/>
    </section>;
}
