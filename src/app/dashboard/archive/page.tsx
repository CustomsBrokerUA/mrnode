import { Suspense } from "react";
import { getDeclarations, getDeclarationsPaginated } from "@/actions/declarations";
import { auth } from "@/auth";
import { getArchiveFormContext } from "@/lib/archive-form-pilot-access";
import { isArchiveFormRolloutEnabled } from "@/lib/archive-form-pilot";
import ArchivePageClient from "./page-client";
import ArchiveLoading from "./loading";

export const dynamic = 'force-dynamic';

async function ArchiveContent() {
    const [pilot, session] = await Promise.all([getArchiveFormContext(), auth()]);
    if (pilot) {
        const firstPage = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', [pilot.companyId]);
        const userId = session?.user?.id || '';
        return <ArchivePageClient key={`${userId}:${pilot.companyId}`} declarations={firstPage.declarations}
            activeCompanyId={pilot.companyId} archiveReturnUserId={userId} archiveFormPilot
            archiveFormRollout={isArchiveFormRolloutEnabled()} total={firstPage.total} totalPages={firstPage.totalPages} />;
    }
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
