import { headers } from "next/headers";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { currentGoogleAccount, googleSettingsCapabilities } from "@/lib/google-auth";
import { googleAuthConfig } from "@/lib/google-auth-policy";
import { AccountSecurityCard } from "./account-security-card";
import { getAccountSecurityNoticeData } from "./account-security-notice-data";

export async function AccountSecurityNotice() {
    const config = googleAuthConfig();
    const props = await getAccountSecurityNoticeData({
        config,
        getHeaders: headers,
        getUserId: async () => (await auth())?.user?.id,
        getAccount: currentGoogleAccount,
        getCapabilities: user => googleSettingsCapabilities(user, config),
        findProof: query => db.companyInvitation.findFirst(query),
    });
    return props && <AccountSecurityCard key={props.dismissalKey} {...props} />;
}
