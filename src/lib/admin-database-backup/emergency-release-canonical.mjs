// Shared owner CLI + server bytes; caller must verify schema/scope first.
export function canonicalEmergencyRelease(x){
    return Buffer.from(JSON.stringify(['MRNODE_EMERGENCY_RELEASE_V1',x.installationId,x.releaseId,x.restoreId,x.claimId,x.receiptId,x.catalogRevision,x.keyGeneration,x.approvalDigest,x.quarantineDigest,
        x.sourceEntryId,x.targetEntryId,x.sourceResource,x.targetResource,x.sourceFenceDigest,x.newBackupDigest,x.oldAuthSecretFingerprint,x.newAuthSecretFingerprint,x.requestedAt,x.expiresAt]),'utf8');
}
export function canonicalEmergencyProviderRelease(e){
    return Buffer.from(JSON.stringify(['MRNODE_EMERGENCY_PROVIDER_FENCE_V1',e.releaseDigest,e.sourceResource,e.targetResource,e.sourceFenceDigest,e.sourceFenceKind,e.oldSourceWritesImpossible,
        e.newBackupDigest,e.separateBackupRestorable,e.oldAuthSecretFingerprint,e.newAuthSecretFingerprint,e.freshSecretPrepared,e.targetNetworkClosed,e.workersStopped,e.checkedAtMs]),'utf8');
}
