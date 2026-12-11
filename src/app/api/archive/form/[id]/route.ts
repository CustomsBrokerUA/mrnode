import { archiveVisibleDeclaration } from '@/lib/archive-visibility';
import { db } from '@/lib/db';
import { getArchiveFormContext } from '@/lib/archive-form-pilot-access';
import { extractArchiveFormBoxes } from '@/lib/archive-form-boxes';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const respond = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    if (!/^[a-zA-Z0-9-]{1,96}$/.test(id)) return respond(null, 404);
    const context = await getArchiveFormContext();
    if (!context) return respond(null, 404);
    const row = await db.declaration.findFirst({
        where: { id, ...archiveVisibleDeclaration, companyId: context.companyId, company: { is: context.companyWhere } },
        select: { xmlData: true },
    });
    if (!row) return respond(null, 404);
    return respond({ boxes: extractArchiveFormBoxes(row.xmlData) });
}
