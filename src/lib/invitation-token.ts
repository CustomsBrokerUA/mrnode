/** Only server-generated invitation IDs may be carried across the login redirect. */
export function readInviteToken(value: unknown): string | undefined {
    return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}
