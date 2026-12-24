import 'server-only';
import {parseRuntimeUploadConfig,parseRuntimePrepareConfig,parseRuntimeRestoreVerifyConfig,parseRuntimeSwitchConfig,parseRuntimeManagementConfig} from './runtime-download-config';
import type {RegistryView} from './control-registry';

export function runtimeUploadIntent(inventory:RegistryView|null){
    const config=parseRuntimeUploadConfig(process.env);
    if(!config||!inventory||inventory.operation||inventory.revision!==inventory.catalog.revision||
        inventory.catalog.activeDatabaseId!==config.target.entryId||
        !inventory.catalog.entries.some(e=>e.id===config.target.entryId&&e.state==='active'&&e.managed&&e.revision===config.target.entryRevision))return null;
    return {catalogRevision:inventory.catalog.revision,prepareEnabled:!!parseRuntimePrepareConfig(process.env),verifyEnabled:!!parseRuntimeRestoreVerifyConfig(process.env),switchEnabled:!!parseRuntimeSwitchConfig(process.env),managementEnabled:!!parseRuntimeManagementConfig(process.env)};
}
