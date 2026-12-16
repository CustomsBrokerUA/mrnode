import Link from "next/link";
import { filterAllowedCompanyIds } from "@/lib/company-access";
import { readArchiveCompanyLink } from "@/lib/archive-company-link";
import { Suspense } from "react";
import { getDeclarations, getDeclarationsPaginated } from "@/actions/declarations";
import { getNoticeArchiveCompany } from "@/actions/notifications";
import { auth } from "@/auth";
import { getArchiveFormContext } from "@/lib/archive-form-pilot-access";
import { isArchiveFormRolloutEnabled } from "@/lib/archive-form-pilot";
import ArchivePageClient from "./page-client";
import ArchiveLoading from "./loading";

export const dynamic = 'force-dynamic';

function UnavailableArchiveLink() {
    return <div className="space-y-3">
        <h1 className="text-2xl font-bold">Архів декларацій</h1>
        <p role="alert">Не вдалося відкрити архів для компаній із цього посилання. Перевірте доступ або оберіть компанії в архіві.</p>
        <Link className="underline" href="/dashboard/archive">Відкрити архів і вибрати компанії</Link>
    </div>;
}

async function ArchiveContent({ notice, company }: { notice?: string | string[]; company?: string | string[] }) {
    const rollout = isArchiveFormRolloutEnabled();
    const hasExplicitScope = rollout && (notice !== undefined || company !== undefined);
    const [pilot, session] = await Promise.all([getArchiveFormContext(), auth()]);
    if (hasExplicitScope && !session?.user?.email) return <UnavailableArchiveLink />;
    if (pilot || hasExplicitScope) {
        let initialCompanyIds: string[] | undefined;
        if (hasExplicitScope) {
            if (notice !== undefined) {
                const id = await getNoticeArchiveCompany(notice);
                if (!id || company !== undefined) return <UnavailableArchiveLink />;
                initialCompanyIds = [id];
            } else {
                const linkedIds = readArchiveCompanyLink(company);
                if (!linkedIds?.length) return <UnavailableArchiveLink />;
                initialCompanyIds = linkedIds;
            }
            const allowed = new Set(await filterAllowedCompanyIds(initialCompanyIds));
            if (!initialCompanyIds.every(id => allowed.has(id))) return <UnavailableArchiveLink />;
        }
        const archiveContextId = pilot?.companyId ?? initialCompanyIds?.[0];
        if (!archiveContextId) return <UnavailableArchiveLink />;
        const firstPage = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', initialCompanyIds ?? [archiveContextId], hasExplicitScope);
        if ('scopeUnavailable' in firstPage && firstPage.scopeUnavailable) return <UnavailableArchiveLink />;
        const userId = session?.user?.id || '';
        return <ArchivePageClient key={JSON.stringify([userId, archiveContextId, initialCompanyIds])} declarations={firstPage.declarations}
            activeCompanyId={archiveContextId} archiveReturnUserId={userId} archiveFormPilot
            archiveFormRollout={rollout} initialCompanyIds={initialCompanyIds} total={firstPage.total} totalPages={firstPage.totalPages} />;
    }
    const activeCompanyId = session?.user?.activeCompanyId || '';
    const declarations = await getDeclarations();
    return <ArchivePageClient key={activeCompanyId} declarations={declarations} activeCompanyId={activeCompanyId} />;
}

export default async function ArchivePage({ searchParams }: {
    searchParams?: Promise<{notice?: string | string[]; company?: string | string[]}>;
} = {}) {
    const {notice, company} = await searchParams ?? {};
    return (
        <Suspense fallback={<ArchiveLoading />}>
            <ArchiveContent notice={notice} company={company} />
        </Suspense>
    );
}
