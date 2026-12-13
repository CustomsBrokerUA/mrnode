function enabled() {
    try {
        const db = new URL(process.env.DATABASE_URL ?? '');
        return process.env.NODE_ENV === 'test' && process.env.MRNODE_LOCAL_ALIAS_MUTATION_GUARD === '1' &&
            ['postgresql:', 'postgres:'].includes(db.protocol) && db.hostname === '127.0.0.1' &&
            db.pathname === '/mrnode_duplicate_dry_run' && !db.search && !db.hash;
    } catch { return false; }
}

// Synthetic only. Do not wire this to an application route or use it with real data.
async function resolvePermanentLink(tx, oldId, trustedUser) {
    if (!enabled() || !/^[A-Za-z0-9-]{1,96}$/.test(oldId ?? '') || !trustedUser?.id || !trustedUser?.email) return null;
    const [resolved] = await tx.$queryRaw`
        SELECT d.id, d."companyId"
        FROM "PermanentDeclarationLinkRehearsal" l
        JOIN "Declaration" d ON (d."companyId",d.id) = (l."companyId",l."canonicalId")
        JOIN "Company" c ON c.id = d."companyId" AND c."isActive" AND c."deletedAt" IS NULL
        JOIN "UserCompany" m ON m."companyId" = c.id AND m."userId" = ${trustedUser.id} AND m."isActive"
        JOIN "User" u ON u.id = m."userId" AND u.email = ${trustedUser.email}
        WHERE l."oldId" = ${oldId} AND NOT EXISTS (SELECT 1 FROM "Declaration" original WHERE original.id = l."oldId")
    `;
    return resolved ?? null;
}

module.exports = { resolvePermanentLink };
