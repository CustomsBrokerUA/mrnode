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

function ScopedArchiveTemporarilyUnavailable() {
    return <div className="space-y-3">
        <h1 className="text-2xl font-bold">Архів декларацій</h1>
        <p role="alert">Архів тимчасово працює в резервному режимі. Посилання на конкретні компанії зараз недоступні.</p>
        <Link className="underline" href="/dashboard/archive">Відкрити звичайний архів</Link>
    </div>;
}

async function ArchiveContent({ notice, company }: { notice?: string | string[]; company?: string | string[] }) {
    const rollout = isArchiveFormRolloutEnabled();
    const hasExplicitScope = notice !== undefined || company !== undefined;
    // The legacy screen is bound to the header company and cannot honor link scope.
    // Keep the ordinary fallback, but never silently replace a linked selection.
    if (!rollout && hasExplicitScope) return <ScopedArchiveTemporarilyUnavailable />;
    const session = await auth();
    if (rollout) {
        if (!session?.user?.id || !session.user.email) return <UnavailableArchiveLink />;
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
        // An ordinary visit waits for the archive's own saved selection/sole membership.
        // Do not render a page from the header company before the selector is ready.
        const firstPage = initialCompanyIds
            ? await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', initialCompanyIds, true)
            : null;
        if (firstPage && 'scopeUnavailable' in firstPage && firstPage.scopeUnavailable) return <UnavailableArchiveLink />;
        const userId = session.user.id;
        return <ArchivePageClient key={JSON.stringify([userId, initialCompanyIds, notice])}
            declarations={firstPage?.declarations ?? []} archiveReturnUserId={userId} archiveFormPilot
            archiveFormRollout independentCompanyScope initialCompanyIds={initialCompanyIds}
            total={firstPage?.total ?? 0} totalPages={firstPage?.totalPages ?? 0} />;
    }
    const pilot = await getArchiveFormContext();
    if (pilot) {
        const firstPage = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', [pilot.companyId], false);
        const userId = session?.user?.id || '';
        return <ArchivePageClient key={JSON.stringify([userId, pilot.companyId])}
            declarations={firstPage.declarations} activeCompanyId={pilot.companyId} archiveReturnUserId={userId}
            archiveFormPilot total={firstPage.total} totalPages={firstPage.totalPages} />;
    }
    const activeCompanyId = session?.user?.activeCompanyId || '';
    const declarations = await getDeclarations();
    const userId = session?.user?.id || '';
    return <ArchivePageClient key={JSON.stringify([userId, activeCompanyId])} declarations={declarations}
        activeCompanyId={activeCompanyId} archiveReturnUserId={userId} />;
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
