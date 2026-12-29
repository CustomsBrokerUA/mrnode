import {notFound} from 'next/navigation';
import {createPublicKey} from 'node:crypto';
import {currentSimpleBackupOwner} from '@/lib/simple-database-backup/runtime';
import {staticBackupConfig} from '@/lib/simple-database-backup/config';
import {AdminBackLink} from '../_components/admin-back-link';
import {LocalManagerPanel} from './local-manager-panel';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';
import styles from '../admin-register.module.css';
export const dynamic='force-dynamic';
export default async function BackupsPage(){
    if(!await currentSimpleBackupOwner())notFound();
    const config=staticBackupConfig(process.env,process.env.DATABASE_URL);
    const signerSpki=config?createPublicKey(config.exportConfig.signingKey).export({type:'spki',format:'der'}).toString('base64'):null;
    const modern=isMobileCabinetRolloutEnabled(true);
    return <section className={modern?styles.root:"w-full min-w-0 max-w-6xl space-y-5"}>
        <header className={modern?styles.header:"space-y-2"}><AdminBackLink/>{modern&&<p className={styles.kicker}>Адміністрування</p>}<h1 className={modern?styles.title:"text-2xl sm:text-3xl font-semibold tracking-tight"}>Резервні копії та бази</h1><p className={modern?styles.description:"text-sm text-slate-600 dark:text-slate-300"}>Збереження, відновлення та керування окремими базами MRNode.</p></header>
        <LocalManagerPanel enabled={process.env.MRNODE_LOCAL_DATABASE_MANAGER==='1'} signerSpki={signerSpki} modern={modern}/>
    </section>;
}
