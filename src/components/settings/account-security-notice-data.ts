import { createHmac } from "node:crypto";
import { GOOGLE_ADMIN_CUSTOM_HOST, GOOGLE_ADMIN_CUSTOM_ORIGIN } from "@/lib/google-auth-policy";
import { accountSecurityRecommendation, type AccountSecuritySuggestion } from "./account-security-recommendation";

type Account = { email: string; role: string };
type Capabilities = { enabled: boolean; linked: boolean; hasPassword: boolean };
type ProofQuery = {
    where: { registrationVerifiedUserId: string; email: string; status: "ACCEPTED"; acceptedAt: { not: null } };
    select: { id: true };
};

export async function getAccountSecurityNoticeData<A extends Account>({
    config, getHeaders, getUserId, getAccount, getCapabilities, findProof,
}: {
    config: { origin: string; secret: string } | null;
    getHeaders: () => Promise<Pick<Headers, "get">>;
    getUserId: () => Promise<string | undefined>;
    getAccount: (userId: string) => Promise<A | null>;
    getCapabilities: (account: A) => Capabilities;
    findProof: (query: ProofQuery) => Promise<{ id: string } | null>;
}): Promise<{ suggestion: AccountSecuritySuggestion; dismissalKey: string } | null> {
    try {
        if (config?.origin !== GOOGLE_ADMIN_CUSTOM_ORIGIN) return null;
        const requestHeaders = await getHeaders();
        if ((requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"))?.toLowerCase() !== GOOGLE_ADMIN_CUSTOM_HOST) return null;
        const userId = await getUserId();
        if (!userId) return null;

        const user = await getAccount(userId);
        if (!user) return null;
        const suggestion = accountSecurityRecommendation(user, getCapabilities(user));
        if (!suggestion) return null;

        if (suggestion === "google") {
            // The registration code itself is deleted on use. A retained
            // accepted invitation can positively attest to the matching user
            // and normalized mailbox; no proof is inferred from a domain.
            const proof = await findProof({
                where: {
                    registrationVerifiedUserId: userId,
                    email: user.email.trim().toLowerCase(),
                    status: "ACCEPTED",
                    acceptedAt: { not: null },
                },
                select: { id: true },
            });
            if (!proof) return null;
        }

        // Do not expose user IDs, email, role or password/identity records to the browser.
        const dismissalKey = createHmac("sha256", config.secret)
            .update(`account-security-card:v1:${userId}:${suggestion}`)
            .digest("hex");
        return { suggestion, dismissalKey };
    } catch {
        // Account advice is optional; never interrupt the dashboard.
        return null;
    }
}
