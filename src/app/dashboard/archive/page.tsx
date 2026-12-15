import { Suspense } from "react";
import { getDeclarations, getDeclarationsPaginated } from "@/actions/declarations";
import { getNoticeArchiveCompany } from "@/actions/notifications";
import { auth } from "@/auth";
import { getArchiveFormContext } from "@/lib/archive-form-pilot-access";
import { isArchiveFormRolloutEnabled } from "@/lib/archive-form-pilot";
import ArchivePageClient from "./page-client";
import ArchiveLoading from "./loading";

export const dynamic = 'force-dynamic';

async function ArchiveContent({ notice }: { notice?: unknown }) {
    const rollout = isArchiveFormRolloutEnabled();
    const [pilot, session, noticeCompanyId] = await Promise.all([
        getArchiveFormContext(), auth(), rollout && notice ? getNoticeArchiveCompany(notice) : null,
    ]);
    if (pilot) {
        const firstPage = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', [noticeCompanyId ?? pilot.companyId]);
        const userId = session?.user?.id || '';
        return <ArchivePageClient key={`${userId}:${pilot.companyId}:${noticeCompanyId ?? ''}`} declarations={firstPage.declarations}
            activeCompanyId={pilot.companyId} archiveReturnUserId={userId} archiveFormPilot
            archiveFormRollout={rollout} initialCompanyId={noticeCompanyId ?? undefined} total={firstPage.total} totalPages={firstPage.totalPages} />;
    }
    const activeCompanyId = session?.user?.activeCompanyId || '';
    const declarations = await getDeclarations();
    return <ArchivePageClient key={activeCompanyId} declarations={declarations} activeCompanyId={activeCompanyId} />;
}

export default async function ArchivePage({ searchParams }: {
    searchParams?: Promise<{notice?: string | string[]}>;
} = {}) {
    const {notice} = await searchParams ?? {};
    return (
        <Suspense fallback={<ArchiveLoading />}>
            <ArchiveContent notice={notice} />
        </Suspense>
    );
}
