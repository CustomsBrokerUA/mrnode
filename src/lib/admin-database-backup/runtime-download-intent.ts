import 'server-only';
import {parseRuntimeDownloadConfig} from './runtime-download-config';
import type {RegistryView} from './control-registry';

/** Only public-safe exact active intent for the owner-only page. No secrets or
 * provider/connection metadata returned to React or the browser. */
export function runtimeDownloadIntent(inventory:RegistryView|null){
    const config=parseRuntimeDownloadConfig(process.env);
    if(!config||!inventory||inventory.operation||inventory.revision!==inventory.catalog.revision||
        inventory.catalog.activeDatabaseId!==config.target.entryId)return null;
    const entry=inventory.catalog.entries.find(e=>e.id===config.target.entryId&&e.managed&&e.state==='active'&&e.revision===config.target.entryRevision);
    return entry?{kind:'download' as const,activeDatabaseId:entry.id,catalogRevision:inventory.catalog.revision}:null;
}

