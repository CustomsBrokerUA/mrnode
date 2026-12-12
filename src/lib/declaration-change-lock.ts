import type { Prisma } from '@prisma/client';

export async function lockDeclarationChanges(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, companyId: string) {
    // All declaration mutations paired with this guard use READ COMMITTED, so
    // reads after a wait see the deletion committed by the previous holder.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:' + companyId}, 0))::text`;
}
