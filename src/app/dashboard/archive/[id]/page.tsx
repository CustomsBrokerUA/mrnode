import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import { canDownloadDeclarationPdf } from "@/lib/declaration-pdf/archive-source";
import { getDeclarationById } from "@/actions/analytics";
import { notFound } from "next/navigation";
import DeclarationDetailsClient from "./page-client";

export const dynamic = 'force-dynamic';

export default async function DeclarationDetailsPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const declaration = await getDeclarationById(id);

    if (!declaration) {
        notFound();
    }

    const [pilot, pdfPilot] = await Promise.all([getArchiveFormPilotContext(), canDownloadDeclarationPdf(id)]);

    return (
        <>
            <div className="hidden">{new Date().toISOString()}</div>
            <DeclarationDetailsClient key={id} declaration={declaration} formPilot={pilot?.companyId === declaration.companyId} pdfPilot={pdfPilot} />
        </>
    );
}
