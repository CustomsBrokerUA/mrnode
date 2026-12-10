
// This is a presentation-only rollout. It grants no company access or permission.
export function isMobileCabinetRolloutEnabled(authenticated: boolean): boolean {
    return authenticated && process.env.MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED === '1';
}
