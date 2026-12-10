import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountSecurityCard } from "./account-security-card";
import { getAccountSecurityNoticeData } from "./account-security-notice-data";
import { accountSecurityRecommendation } from "./account-security-recommendation";
import { googleAuthConfig } from "@/lib/google-auth-policy";

type Account = { email: string; role: string; passwordHash: string | null; googleIdentity: { userId: string } | null };
const mock = {
    host: "mrnode.brokerua.com", forwardedHost: null as string | null,
    sessionId: "account-fixture" as string | null, account: null as Account | null,
    lookup: vi.fn<(userId: string) => Promise<Account | null>>(),
    proof: vi.fn(),
    enabled: true,
};

const noticeData = () => getAccountSecurityNoticeData({
    config: googleAuthConfig(),
    getHeaders: async () => new Headers(mock.forwardedHost
        ? { host: mock.host, "x-forwarded-host": mock.forwardedHost }
        : { host: mock.host }),
    getUserId: async () => mock.sessionId ?? undefined,
    getAccount: mock.lookup,
    getCapabilities: (account: Account) => ({
        enabled: mock.enabled, linked: !!account.googleIdentity, hasPassword: account.passwordHash != null,
    }),
    findProof: mock.proof,
});
async function AccountSecurityNotice() {
    const props = await noticeData();
    return props && <AccountSecurityCard key={props.dismissalKey} {...props} />;
}

const passwordOnly = { enabled: true, linked: false, hasPassword: true };
const owner = { email: "owner-fixture@gmail.com", role: "BROKER" };

beforeEach(() => {
    mock.host = "mrnode.brokerua.com";
    mock.forwardedHost = null;
    mock.sessionId = "account-fixture";
    mock.account = { email: "member42@gmail.com", role: "BROKER", passwordHash: "synthetic-fixture", googleIdentity: null };
    mock.enabled = true;
    mock.lookup.mockReset().mockImplementation(async () => mock.account);
    mock.proof.mockReset().mockResolvedValue({ id: "verified-invitation-fixture" });
    vi.stubEnv("MRNODE_GOOGLE_ORIGIN", "https://mrnode.brokerua.com");
    vi.stubEnv("MRNODE_GOOGLE_PUBLIC_LOGIN", "1");
    vi.stubEnv("MRNODE_GOOGLE_BRAND_VERIFIED", "1");
    vi.stubEnv("AUTH_SECRET", "test-only-fixture-secret-with-32-bytes");
    vi.stubEnv("AUTH_GOOGLE_ID", "fixture.apps.googleusercontent.com");
    vi.stubEnv("AUTH_GOOGLE_SECRET", "fixture-secret");
    localStorage.clear();
});

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("account security suggestions", () => {
    it("offers linking only for plausible plain Gmail addresses and never normalizes identity aliases", () => {
        expect(accountSecurityRecommendation({ ...owner, email: "  MEMBER.42@GMAIL.COM " }, passwordOnly)).toBe("google");
        for (const email of ["user@company.example", "member42@gmail.com.evil", "member42@fakegmail.com",
            "member..42@gmail.com", "member42+alias@gmail.com", "member42@googlemail.com", "member42@gmail.com@evil", "test@gmail.com"]) {
            expect(accountSecurityRecommendation({ ...owner, email }, passwordOnly), email).toBeNull();
        }
    });

    it("advises a confirmed linked user to add a password regardless of domain, excludes admin and complete accounts", () => {
        const linkedOnly = { ...passwordOnly, linked: true, hasPassword: false };
        expect(accountSecurityRecommendation({ ...owner, email: "user@company.example" }, linkedOnly)).toBe("password");
        expect(accountSecurityRecommendation({ ...owner, email: "andrii@brokerua.com" }, linkedOnly)).toBeNull();
        expect(accountSecurityRecommendation({ ...owner, role: "ADMIN" }, passwordOnly)).toBeNull();
        expect(accountSecurityRecommendation(owner, { ...passwordOnly, enabled: false })).toBeNull();
        expect(accountSecurityRecommendation(owner, { ...passwordOnly, linked: true })).toBeNull();
        expect(accountSecurityRecommendation(owner, { ...passwordOnly, hasPassword: false })).toBeNull();
    });

    it("does not query accounts without authentication, on the alternate host, or with Google configuration unavailable", async () => {
        mock.sessionId = null;
        expect(await AccountSecurityNotice()).toBeNull();
        mock.sessionId = "account-fixture";
        mock.host = "mrnode.onrender.com";
        expect(await AccountSecurityNotice()).toBeNull();
        mock.host = "mrnode.brokerua.com";
        mock.forwardedHost = "mrnode.brokerua.com.evil";
        expect(await AccountSecurityNotice()).toBeNull();
        mock.forwardedHost = null;
        vi.stubEnv("MRNODE_GOOGLE_PUBLIC_LOGIN", "0");
        vi.stubEnv("MRNODE_GOOGLE_PILOT_EMAIL", "");
        expect(await AccountSecurityNotice()).toBeNull();
        expect(mock.lookup).not.toHaveBeenCalled();
    });

    it("does not render the card for ineligible or business-email password users, or after the additional method is linked", async () => {
        mock.enabled = false;
        expect(await AccountSecurityNotice()).toBeNull();
        mock.enabled = true;
        mock.account!.email = "user@company.example";
        expect(await AccountSecurityNotice()).toBeNull();
        mock.account!.email = "member42@gmail.com";
        mock.account!.googleIdentity = { userId: "account-fixture" };
        expect(await AccountSecurityNotice()).toBeNull();
        expect(mock.proof).not.toHaveBeenCalled();
    });

    it("requires a retained confirmation for this exact user and current Gmail; self-signup has no marker", async () => {
        mock.account!.email = "  MEMBER.42@GMAIL.COM  ";
        mock.proof.mockResolvedValue(null);
        expect(await AccountSecurityNotice()).toBeNull();
        expect(mock.proof).toHaveBeenCalledWith({
            where: { registrationVerifiedUserId: "account-fixture", email: "member.42@gmail.com",
                status: "ACCEPTED", acceptedAt: { not: null } },
            select: { id: true },
        });
        mock.proof.mockResolvedValue({ id: "verified-invitation-fixture" });
        expect(await AccountSecurityNotice()).not.toBeNull();
    });

    it("links to real Settings and remembers dismissal per opaque account, not by email or user ID", async () => {
        mock.sessionId = "dismiss-fixture";
        const first = render(await AccountSecurityNotice());
        expect(await screen.findByText("Спробуйте додати вхід через Google")).toBeVisible();
        expect(screen.getByRole("link", { name: "Налаштування облікового запису" }))
            .toHaveAttribute("href", "/dashboard/settings?section=account#google-account");
        fireEvent.click(screen.getByRole("button", { name: "Більше не показувати цю пораду" }));
        expect(screen.queryByRole("complementary")).toBeNull();
        const storedKeys = Object.keys(localStorage);
        expect(storedKeys).toHaveLength(1);
        expect(storedKeys[0]).toMatch(/^mrnode:account-security-card:[a-f0-9]{64}$/);
        expect(storedKeys[0]).not.toMatch(/dismiss-fixture|member42/);
        first.unmount();

        const same = render(await AccountSecurityNotice());
        expect(screen.queryByRole("complementary")).toBeNull();
        same.unmount();
        mock.sessionId = "different-account";
        render(await AccountSecurityNotice());
        expect(await screen.findByText("Спробуйте додати вхід через Google")).toBeVisible();
    });

    it("advises setting a password only when linked and removes it after the next server read", async () => {
        mock.account = { email: "user@company.example", role: "BROKER", passwordHash: null, googleIdentity: { userId: "account-fixture" } };
        render(await AccountSecurityNotice());
        expect(await screen.findByText("Додайте пароль для входу в MRNode")).toBeVisible();
        expect(mock.proof).not.toHaveBeenCalled();
        mock.account.passwordHash = "new-fixture";
        expect(await AccountSecurityNotice()).toBeNull();
    });
});
