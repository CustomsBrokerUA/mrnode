import Link from "next/link";
import { getInvitationByToken } from "@/actions/companies";
import { InviteClient } from "./invite-client";
import { LegacyInviteClient } from "./legacy-invite-client";

export const metadata = { title: "Запрошення до компанії | MRNode", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const { invitation, legacy, error } = await getInvitationByToken(token);
    return (
        <main className="flex min-h-dvh items-center justify-center bg-slate-50 p-4 dark:bg-slate-950">
            {invitation ? <InviteClient data={invitation} token={token} /> : legacy ? (
                <div className="w-full max-w-md"><LegacyInviteClient initialData={legacy} token={token} /></div>
            ) : (
                <section className="w-full max-w-md space-y-4 rounded-xl bg-white p-6 shadow dark:bg-slate-900">
                    <h1 className="text-xl font-semibold">{error ?? "Запрошення недійсне"}</h1>
                    {!error?.includes("вже прийнято") && <p>Попросіть власника компанії створити нове запрошення.</p>}
                    <Link href="/dashboard/companies" className="underline underline-offset-4">Перейти до своїх компаній</Link>
                </section>
            )}
        </main>
    );
}
