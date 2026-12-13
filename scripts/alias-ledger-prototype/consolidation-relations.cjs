// Read-only relation check for an already proven short/full pair.
// Keep this planner separate from any database mutation.
const metadata = new Set(['id', 'declarationId', 'updatedAt']);
const has = value => value !== null && value !== undefined && value !== '';
const normalizeType = value => {
    if (typeof value !== 'string') return value;
    const m = value.trim().toUpperCase().match(/^([A-ZА-ЯІЇЄҐ]{2})(?:\s*\/\s*|\s+)([0-9]{2})(?:\s*\/\s*|\s+)([A-ZА-ЯІЇЄҐ]{2})$/u);
    return m ? m.slice(1).join('/') : value;
};
const equivalent = (key, a, b) => {
    if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
    if (key === 'declarationType') return normalizeType(a) === normalizeType(b);
    return Object.is(a,b);
};

function planRelations(short, full) {
    if (!short?.id || !full?.id || short.id === full.id || !short.companyId ||
        short.companyId !== full.companyId) return { eligible: false, reason: 'invalid-scope' };
    const fields = ['date', 'declarantName', 'senderName', 'recipientName'];
    const archiveFields = fields.filter(key => has(short[key]) && !equivalent(key,short[key],full[key]));
    const summaryFields = Object.keys(short.summary ?? {}).filter(key => !metadata.has(key) &&
        has(short.summary[key]) && !equivalent(key,short.summary[key],full.summary?.[key]));
    const fullCodes = new Set((full.hsCodes ?? []).map(row => row.hsCode));
    const codesNotOnFull = (short.hsCodes ?? []).filter(row => !fullCodes.has(row.hsCode)).length;
    const commentsToRepoint = (short.comments ?? []).length;
    // Unique customs/bookkeeping fields are never copied into canonical fields
    // automatically; that would change the surviving declaration's meaning.
    const eligible = !archiveFields.length && !summaryFields.length && !codesNotOnFull;
    return { eligible, archiveFields, summaryFields, codesNotOnFull, commentsToRepoint };
}

module.exports = { planRelations };
