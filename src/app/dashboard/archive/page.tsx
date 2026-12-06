import { Suspense } from "react";
import { getDeclarations, getDeclarationsPaginated } from "@/actions/declarations";
import { auth } from "@/auth";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import ArchivePageClient from "./page-client";
import ArchiveLoading from "./loading";

export const dynamic = 'force-dynamic';

async function ArchiveContent() {
    const pilot = await getArchiveFormPilotContext();
    if (pilot) {
        const firstPage = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', [pilot.companyId]);
        return <ArchivePageClient key={pilot.companyId} declarations={firstPage.declarations}
            activeCompanyId={pilot.companyId} archiveFormPilot total={firstPage.total} totalPages={firstPage.totalPages} />;
    }
    const session = await auth();
    const activeCompanyId = session?.user?.activeCompanyId || '';
    const declarations = await getDeclarations();
    return <ArchivePageClient key={activeCompanyId} declarations={declarations} activeCompanyId={activeCompanyId} />;
}

export default async function ArchivePage() {
    return (
        <Suspense fallback={<ArchiveLoading />}>
            <ArchiveContent />
        </Suspense>
    );
}
