// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import LoginPage from "./page";

const mocks = vi.hoisted(() => ({
    auth: vi.fn(),
    readInvite: vi.fn(),
    redirect: vi.fn((path: string) => { throw new Error(path); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/invitation-pilot-auth", () => ({
    readCompanyAuthInvite: mocks.readInvite,
    readPilotAuthInvite: vi.fn(),
}));
vi.mock("@/lib/invitation-email", () => ({ getPasswordRecoveryMailer: () => null }));
vi.mock("@/lib/password-recovery-policy", () => ({ recoveryConfig: () => null }));
vi.mock("@/lib/google-auth-policy", () => ({ googleAuthConfig: () => null }));
vi.mock("@/components/google-auth-button", () => ({ GoogleAuthButton: () => null }));
vi.mock("./login-form", () => ({ default: ({ inviteUnavailable }: {inviteUnavailable: boolean}) =>
    <div>{inviteUnavailable ? "Invitation expired" : "Login form"}</div> }));

const page = (params: {invite?: string; google?: string} = {}) => LoginPage({ searchParams: Promise.resolve(params) });

describe("login when Google returns to the sign-in page", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.auth.mockResolvedValue(null);
        mocks.readInvite.mockResolvedValue(undefined);
    });

    it("sends a signed-in account with a company to the dashboard even on the old login screen", async () => {
        mocks.auth.mockResolvedValue({ user: { id: "fixture", companies: [{ companyId: "demo" }] } });
        await expect(page({ google: "failed" })).rejects.toThrow("/dashboard");
    });

    it("continues a new account without a company into onboarding", async () => {
        mocks.auth.mockResolvedValue({ user: { id: "fixture", companies: [] } });
        await expect(page()).rejects.toThrow("/onboarding");
    });

    it("preserves a validated invitation without accepting it or honoring an arbitrary URL", async () => {
        mocks.auth.mockResolvedValue({ user: { id: "fixture", activeCompanyId: "demo" } });
        mocks.readInvite.mockResolvedValueOnce("valid-fixture");
        await expect(page({ invite: "valid-fixture" })).rejects.toThrow("/invite/valid-fixture");
        await expect(page({ invite: "https://example.invalid" })).rejects.toThrow("/dashboard");
    });

    it("keeps the login form when there is no valid session", async () => {
        expect(renderToStaticMarkup(await page())).toContain("Login form");
        expect(renderToStaticMarkup(await page({ invite:"expired" }))).toContain("Invitation expired");
        expect(mocks.redirect).not.toHaveBeenCalled();
    });
});
