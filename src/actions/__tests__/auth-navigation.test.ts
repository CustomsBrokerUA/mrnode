import { beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialsSignin } from "next-auth";
import { login, loginAsDemo } from "../login";
import { logout } from "../logout";

const { signIn, signOut, redirect, findUnique } = vi.hoisted(() => ({
    signIn: vi.fn(),
    signOut: vi.fn(),
    redirect: vi.fn(),
    findUnique: vi.fn(),
}));

vi.mock("next-auth", async () => {
    const { AuthError, CredentialsSignin } = await import("@auth/core/errors");
    return { AuthError, CredentialsSignin };
});
vi.mock("@/auth", () => ({ signIn, signOut }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique } } }));

const credentials = { email: "fixture@example.com", password: "fixture-only" };
const oldOrigin = "https://mrnode.onrender.com";

beforeEach(() => {
    vi.resetAllMocks();
    signIn.mockImplementation(async (_provider, options) => oldOrigin + options.redirectTo);
    signOut.mockResolvedValue(oldOrigin + "/");
});

describe("password authentication navigation", () => {
    it.each([
        [{ activeCompanyId: "fixture-company" }, "/dashboard"],
        [{ companies: [] }, "/onboarding"],
    ])("uses the local route %s after Auth.js returns the old origin", async (user, path) => {
        findUnique.mockResolvedValue(user);
        await login(credentials);
        expect(signIn).toHaveBeenCalledWith("credentials", { ...credentials, redirect: false, redirectTo: path });
        expect(redirect).toHaveBeenCalledExactlyOnceWith(path);
    });

    it("does not redirect on rejected credentials", async () => {
        findUnique.mockResolvedValue({ activeCompanyId: "fixture-company" });
        signIn.mockRejectedValue(new CredentialsSignin());
        await expect(login(credentials)).resolves.toEqual({ error: "Invalid credentials!" });
        expect(redirect).not.toHaveBeenCalled();
    });

    it("does not treat an Auth.js error URL as successful login", async () => {
        findUnique.mockResolvedValue({ activeCompanyId: "fixture-company" });
        signIn.mockResolvedValue(oldOrigin + "/api/auth/error?error=CredentialsSignin");
        await expect(login(credentials)).resolves.toEqual({ error: "Something went wrong!" });
        expect(redirect).not.toHaveBeenCalled();
    });

    it("keeps demo and logout navigation on the origin that set or cleared the cookie", async () => {
        await loginAsDemo();
        expect(redirect).toHaveBeenLastCalledWith("/dashboard");
        await logout();
        expect(signOut).toHaveBeenCalledWith({ redirectTo: "/", redirect: false });
        expect(redirect).toHaveBeenLastCalledWith("/");
    });
});
