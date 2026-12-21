/** Scope of a complete authorization rehearsal, recorded by the independent operator only.
 * This marker is not itself evidence; publish it only when each domain has been checked
 * against the exact deployed build, and invalidate it on scope/schema/implementation change.
 */
export const RECOVERY_COVERAGE_VERSION = 'mrnode-recovery-access-v1';
export const RECOVERY_COVERAGE = {
    membershipAndRoles: 1,
    companyLifecycleAndLegacy: 2,
    accountLifecycleAndAdmin: 4,
    passwordAndGoogle: 8,
    sessionsAndPendingOperations: 16,
    invitationsAndRecoveryArtifacts: 32,
} as const;
export const ALL_RECOVERY_COVERAGE = Object.values(RECOVERY_COVERAGE).reduce<number>((a,b)=>a+b,0);
export function isRecoveryCoverageComplete(version: unknown, mask: unknown) {
    return version === RECOVERY_COVERAGE_VERSION && mask === ALL_RECOVERY_COVERAGE;
}
