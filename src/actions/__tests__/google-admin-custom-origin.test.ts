// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { startGoogleAuth } from "../google-auth";
import { GET } from "@/app/api/auth/[...nextauth]/route";
import { GOOGLE_ADMIN_CUSTOM_ORIGIN as origin, GOOGLE_CALLBACK_PATH } from "@/lib/google-auth-policy";

const fakes = vi.hoisted(() => ({
    auth: vi.fn(),
    signIn: vi.fn(),
    requestOrigin: vi.fn(),
    redirect: vi.fn(),
    writeIntent: vi.fn(),
    readIntent: vi.fn(),
    clearIntent: vi.fn(),
    callback: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/auth", () => ({ auth: fakes.auth, signIn: fakes.signIn, handlers: { GET: fakes.callback } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(fakes.requestOrigin() ? { origin: fakes.requestOrigin() } : {}) }));
vi.mock("next/navigation", () => ({ redirect: fakes.redirect }));
vi.mock("@/lib/google-auth", () => ({ googleIntentContext: { run: (_intent: unknown, fn: () => unknown) => fn() } }));
vi.mock("@/lib/google-auth-intent", () => ({
    writeGoogleIntent: fakes.writeIntent, readGoogleIntent: fakes.readIntent, clearGoogleIntent: fakes.clearIntent,
}));
vi.mock("@/lib/invitation-pilot-auth", () => ({ readPilotAuthInvite: vi.fn() }));

const clientId = "fake-new.apps.googleusercontent.com";
const legacy = "https://mrnode.onrender.com";
const state = "synthetic-oauth-state";
const callback = origin + GOOGLE_CALLBACK_PATH;
const mockAuthorizationUrl = (redirectUri: string, id = clientId) => "https://accounts.google.com/o/oauth2/v2/auth?" +
    new URLSearchParams({ state, redirect_uri: redirectUri, client_id: id }).toString();

function form(mode: string, invite?: string) {
    const data = new FormData();
    data.set("mode", mode);
    if (invite) data.set("invite", invite);
    return data;
}
function callbackRequest(requestOrigin: string) {
    return new NextRequest(requestOrigin + GOOGLE_CALLBACK_PATH + "?" + new URLSearchParams({ state }), {
        headers: { host: new URL(requestOrigin).host },
    });
}

describe("existing administrator Google pilot on the custom origin", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
        Object.entries({
            NODE_ENV: "production",
            AUTH_URL: origin,
            AUTH_GOOGLE_ID: "fake-old.apps.googleusercontent.com",
            AUTH_GOOGLE_SECRET: "synthetic-old-client-secret",
            MRNODE_GOOGLE_BROKERUA_PILOT: "1",
            MRNODE_GOOGLE_BROKERUA_ID_PENDING: clientId,
            MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "synthetic-new-client-secret",
            AUTH_SECRET: "synthetic-auth-secret-32-characters-long",
            MRNODE_GOOGLE_ORIGIN: origin,
            MRNODE_GOOGLE_PILOT_EMAIL: "andrii@brokerua.com",
            MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: "ae39af36-16a8-4f5c-91d6-9c3adeb683dc",
            MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-11T15:00:00Z",
        }).forEach(([key, value]) => vi.stubEnv(key, value));
        fakes.requestOrigin.mockReturnValue(origin);
        fakes.signIn.mockResolvedValue(mockAuthorizationUrl(callback));
        fakes.writeIntent.mockResolvedValue(true);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it("starts login only from the custom origin and with the exact Google client and callback", async () => {
        await startGoogleAuth(form("login"));
        expect(fakes.signIn).toHaveBeenCalledWith("google", { redirect: false, redirectTo: origin + "/auth/google/finish?mode=login" }, { prompt: "select_account" });
        expect(fakes.writeIntent).toHaveBeenCalledWith({ mode: "login" }, state);
        expect(fakes.redirect).toHaveBeenLastCalledWith(mockAuthorizationUrl(callback));
    });

    it.each([legacy, "https://mrnode.brokerua.com.example.test", undefined])("rejects a login starting at %s", async (incoming) => {
        fakes.requestOrigin.mockReturnValue(incoming);
        await startGoogleAuth(form("login"));
        expect(fakes.signIn).not.toHaveBeenCalled();
        expect(fakes.redirect).toHaveBeenLastCalledWith("/login?google=failed");
    });

    it.each([
        mockAuthorizationUrl(legacy + GOOGLE_CALLBACK_PATH),
        mockAuthorizationUrl(callback, "fake-old.apps.googleusercontent.com"),
    ])("rejects an unexpected outbound client or callback", async (destination) => {
        fakes.signIn.mockResolvedValue(destination);
        await startGoogleAuth(form("login"));
        expect(fakes.writeIntent).not.toHaveBeenCalled();
        expect(fakes.redirect).toHaveBeenLastCalledWith("/login?google=failed");
    });

    it("keeps registration, invitations, and Google password setup disabled", async () => {
        await startGoogleAuth(form("register"));
        await startGoogleAuth(form("login", "synthetic-invite"));
        await startGoogleAuth(form("password"));
        expect(fakes.signIn).not.toHaveBeenCalled();
    });

    it("passes only the custom host callback into Auth.js", async () => {
        const rejected = await GET(callbackRequest(legacy));
        expect(rejected.headers.get("location")).toBe(origin + "/login?google=failed");
        expect(fakes.readIntent).not.toHaveBeenCalled();
        expect(fakes.callback).not.toHaveBeenCalled();

        fakes.readIntent.mockResolvedValue({ mode: "login" });
        fakes.callback.mockResolvedValue(new Response(null, { status: 204 }));
        const accepted = await GET(callbackRequest(origin));
        expect(accepted.status).toBe(204);
        expect(fakes.readIntent).toHaveBeenCalledWith(state);
        expect(fakes.clearIntent).toHaveBeenCalledOnce();
        expect(fakes.callback.mock.calls[0]?.[0].nextUrl.searchParams.get("callbackUrl")).toBe(origin + "/auth/google/finish?mode=login");
    });
    it("allows verified public registration only on the canonical origin with recovery enabled", async () => {
        vi.stubEnv("MRNODE_GOOGLE_PUBLIC_LOGIN", "1");
        vi.stubEnv("MRNODE_GOOGLE_BRAND_VERIFIED", "1");
        vi.stubEnv("MRNODE_GOOGLE_PUBLIC_REGISTRATION", "1");
        vi.stubEnv("MRNODE_GOOGLE_ADMIN_PILOT_UNTIL", "2026-12-10T14:00:00Z");
        await startGoogleAuth(form("register"));
        expect(fakes.signIn).not.toHaveBeenCalled();
        vi.stubEnv("MRNODE_PASSWORD_RESET_GOOGLE_SIGNUP", "1");
        vi.stubEnv("MRNODE_PASSWORD_RESET_ORIGIN", origin);
        vi.stubEnv("MRNODE_INVITE_MAIL_KEY", "test-only");
        vi.stubEnv("MRNODE_INVITE_MAIL_FROM", "test@example.invalid");
        fakes.requestOrigin.mockReturnValue(legacy);
        await startGoogleAuth(form("register"));
        expect(fakes.signIn).not.toHaveBeenCalled();
        fakes.requestOrigin.mockReturnValue(origin);
        await startGoogleAuth(form("register"));
        expect(fakes.writeIntent).toHaveBeenCalledWith({ mode: "register" }, state);
        expect((await GET(callbackRequest(legacy))).headers.get("location")).toBe(origin + "/login?google=failed");
        expect(fakes.readIntent).not.toHaveBeenCalled();
    });

});
