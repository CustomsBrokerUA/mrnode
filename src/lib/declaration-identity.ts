import 'server-only';

import { Prisma } from '@prisma/client';

type Refs = { customsId?: string | null; mrn?: string | null };
type Match = { id: string; customsId: string | null; mrn: string | null };
type Bound = { customsId: string | null; mrn: string | null };
type Result = { kind: 'conflict' } | ({ kind: 'new' } & Bound) | ({kind:'existing'; match:Match} & Bound);

const clean = (x?: string | null) => x?.trim() || null;

// Match String.trim's outer whitespace without a regex scan, including
// historically imported non-breaking spaces. All comparison is literal.
const outerSpace = Prisma.raw(String.raw`U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff'`);

/** Call only inside the company declaration write lock, at READ COMMITTED. */
export async function resolveDeclarationIdentity(tx: Pick<Prisma.TransactionClient,'$queryRaw'>,
    companyId: string, incoming: Refs): Promise<Result> {
    const customsId = clean(incoming.customsId);
    const mrn = clean(incoming.mrn);
    if (!customsId && !mrn) return {kind:'conflict'};
    const normalizedGuid = customsId?.toLowerCase();
    const normalizedMrn = mrn?.toUpperCase();
    const predicates = [
        ...(normalizedGuid ? [Prisma.sql`lower(btrim("customsId",${outerSpace}) COLLATE "C")=${normalizedGuid}`] : []),
        ...(normalizedMrn ? [Prisma.sql`upper(btrim(mrn,${outerSpace}) COLLATE "C")=${normalizedMrn}`] : []),
    ];
    const matches = await tx.$queryRaw<Match[]>(Prisma.sql`
        SELECT id,"customsId",mrn FROM "Declaration"
        WHERE "companyId"=${companyId} AND (${Prisma.join(predicates,' OR ')}) LIMIT 2
    `);
    const match = matches[0];
    if (!match) return {kind:'new',customsId,mrn};
    const storedGuid = clean(match.customsId);
    const storedMrn = clean(match.mrn);
    if (matches.length > 1 ||
        (normalizedGuid && storedGuid && storedGuid.toLowerCase() !== normalizedGuid) ||
        (normalizedMrn && storedMrn && storedMrn.toUpperCase() !== normalizedMrn)) return {kind:'conflict'};
    return {kind:'existing',match,customsId:storedGuid ?? customsId,mrn:storedMrn ? match.mrn : mrn};
}

/** A contradictory response must not create whichever complete pair arrived first. */
export function isUnambiguousIdentityBatch<T>(rows: readonly T[], refs: (row:T)=>Refs) {
    const guidToMrn = new Map<string, Set<string>>();
    const mrnToGuid = new Map<string, Set<string>>();
    const add = (map:Map<string,Set<string>>,key:string,value:string) => {
        const values = map.get(key) ?? new Set<string>();
        values.add(value);
        map.set(key,values);
    };
    for (const row of rows) {
        const r=refs(row), guid=clean(r.customsId)?.toLowerCase(), mrn=clean(r.mrn)?.toUpperCase();
        if (guid && mrn) { add(guidToMrn,guid,mrn); add(mrnToGuid,mrn,guid); }
    }
    const conflictingGuids=new Set<string>();
    const conflictingMrns=new Set<string>();
    for(const [guid,mrns] of guidToMrn) if(mrns.size>1) {
        conflictingGuids.add(guid);
        for(const mrn of mrns) conflictingMrns.add(mrn);
    }
    for(const [mrn,guids] of mrnToGuid) if(guids.size>1) {
        conflictingMrns.add(mrn);
        for(const guid of guids) conflictingGuids.add(guid);
    }
    return (row:T) => {
        const r=refs(row), guid=clean(r.customsId)?.toLowerCase(), mrn=clean(r.mrn)?.toUpperCase();
        return !(guid && conflictingGuids.has(guid)) && !(mrn && conflictingMrns.has(mrn));
    };
}
