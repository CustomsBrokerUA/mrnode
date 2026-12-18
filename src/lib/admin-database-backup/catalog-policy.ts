// Policy over server-verified inventory. This module never accepts a DSN or provider credential.
export type DatabaseState = 'active' | 'restored' | 'retired' | 'restoring' | 'deleting';
export type DatabaseDescriptor = {
    id: string;
    label: string;
    revision: number;
    state: DatabaseState;
    managed: boolean;
    retentionHold: boolean;
};
export type CatalogOwner = { id: string; email: string; sessionVersion: number };
export type BackupOwnerConfig = { enabled: boolean; ownerId: string; ownerEmail: string };
export type DatabaseCatalog = {
    revision: number;
    activeDatabaseId: string;
    entries: readonly DatabaseDescriptor[];
};
export type DeleteIntent = {
    databaseId: string;
    databaseRevision: number;
    catalogRevision: number;
    confirmation: string;
};
export type DeleteDecision = 'allowed' | 'unavailable' | 'stale' | 'active' | 'protected' | 'confirm';

export function isBackupOwner(config: BackupOwnerConfig, account: CatalogOwner | null | undefined): boolean {
    return config.enabled && !!config.ownerId && !!config.ownerEmail && !!account
        && Number.isSafeInteger(account.sessionVersion) && account.sessionVersion >= 0
        && account.id === config.ownerId && account.email === config.ownerEmail;
}

export function decideDatabaseDeletion(input: {
    authorizedOwner: boolean;
    reauthenticated: boolean;
    catalog: DatabaseCatalog;
    intent: DeleteIntent;
}): DeleteDecision {
    if (!input.authorizedOwner || !input.reauthenticated) return 'unavailable';
    const { catalog, intent } = input;
    if (catalog.revision !== intent.catalogRevision) return 'stale';
    const matching = catalog.entries.filter((entry) => entry.id === intent.databaseId);
    const active = catalog.entries.filter((entry) => entry.state === 'active');
    // Missing or inconsistent provider inventory disables destructive operations.
    if (matching.length !== 1 || active.length !== 1 || active[0].id !== catalog.activeDatabaseId) return 'unavailable';
    const target = matching[0];
    if (target.revision !== intent.databaseRevision) return 'stale';
    if (target.id === catalog.activeDatabaseId || target.state === 'active') return 'active';
    if (!target.managed || target.retentionHold || (target.state !== 'restored' && target.state !== 'retired')) return 'protected';
    // The typed value distinguishes even two entries with the same display label.
    if (intent.confirmation !== target.id) return 'confirm';
    return 'allowed';
}

export type BoundDatabaseProof = {
    databaseId: string;
    databaseRevision: number;
    checkedAtMs: number;
};
export type SwitchIntent = {
    fromId: string;
    toId: string;
    toRevision: number;
    catalogRevision: number;
    confirmation: string;
};
export type SwitchDecision = 'ready' | 'unavailable' | 'stale' | 'target' | 'confirm' | 'needs-recovery-point' | 'needs-verified-restore';

export function decideDatabaseSwitch(input: {
    authorizedOwner: boolean;
    reauthenticated: boolean;
    deploymentSupported: boolean;
    operationInProgress: boolean;
    catalog: DatabaseCatalog;
    intent: SwitchIntent;
    currentRecovery: (BoundDatabaseProof & { downloadable: boolean; testedRestoration: boolean }) | null;
    targetVerification: (BoundDatabaseProof & { isolated: boolean; schemaCompatible: boolean; backgroundSyncDisabled: boolean }) | null;
    nowMs: number;
    freshnessMs: number;
}): SwitchDecision {
    if (!input.authorizedOwner || !input.reauthenticated || !input.deploymentSupported || input.operationInProgress) return 'unavailable';
    const { catalog, intent, nowMs, freshnessMs } = input;
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(freshnessMs) || freshnessMs < 1 || freshnessMs > 60 * 60 * 1000) return 'unavailable';
    if (catalog.revision !== intent.catalogRevision || catalog.activeDatabaseId !== intent.fromId) return 'stale';
    if (new Set(catalog.entries.map(({id}) => id)).size !== catalog.entries.length) return 'unavailable';
    const active = catalog.entries.filter(({state}) => state === 'active');
    if (active.length !== 1 || active[0].id !== intent.fromId) return 'unavailable';
    const target = catalog.entries.find(({id}) => id === intent.toId);
    if (!target || target.id === intent.fromId || !target.managed || !['restored', 'retired'].includes(target.state)) return 'target';
    if (target.revision !== intent.toRevision) return 'stale';
    if (intent.confirmation !== target.id) return 'confirm';
    const matches = (proof: BoundDatabaseProof, entry: DatabaseDescriptor) =>
        proof.databaseId === entry.id && proof.databaseRevision === entry.revision
        && Number.isSafeInteger(proof.checkedAtMs) && proof.checkedAtMs <= nowMs
        && nowMs - proof.checkedAtMs <= freshnessMs;
    if (!input.currentRecovery?.downloadable || !input.currentRecovery.testedRestoration ||
        !matches(input.currentRecovery, active[0])) return 'needs-recovery-point';
    if (!input.targetVerification?.isolated || !input.targetVerification.schemaCompatible ||
        !input.targetVerification.backgroundSyncDisabled || !matches(input.targetVerification, target)) return 'needs-verified-restore';
    return 'ready';
}
