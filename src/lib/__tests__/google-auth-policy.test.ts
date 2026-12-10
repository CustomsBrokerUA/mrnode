import { describe, expect, it } from "vitest";
import { canRegisterWithGoogle, eligibleGoogleUser, GOOGLE_ADMIN_EMAIL, googleAuthConfig, googleErrorPath, googleMessage, readGoogleProfile } from "../google-auth-policy";

const config = {
    NODE_ENV: "production",
    AUTH_GOOGLE_ID: "test.apps.googleusercontent.com",
    AUTH_GOOGLE_SECRET: "fake-secret",
    AUTH_SECRET: "synthetic-auth-secret-32-characters-long",
    MRNODE_GOOGLE_PILOT_EMAIL: "Pilot@Example.TEST",
    MRNODE_GOOGLE_ORIGIN: "https://app.example.test",
};

describe("Google authentication pilot policy", () => {
    it("requires all configuration and fails closed for demo, fallback secret, and non-HTTPS or dirty origins", () => {
        expect(googleAuthConfig(config)).toMatchObject({ pilotEmail: "pilot@example.test", secure: true });
        for (const override of [
            { AUTH_GOOGLE_ID: undefined }, { AUTH_GOOGLE_SECRET: undefined }, { AUTH_SECRET: "short" },
            { MRNODE_GOOGLE_PILOT_EMAIL: undefined }, { MRNODE_GOOGLE_PILOT_EMAIL: "test@gmail.com" },
            { MRNODE_GOOGLE_ORIGIN: "http://app.example.test" }, { MRNODE_GOOGLE_ORIGIN: "https://app.example.test/login" },
            { MRNODE_GOOGLE_ORIGIN: "https://app.example.test:1234#fragment" },
        ]) expect(googleAuthConfig({ ...config, ...override })).toBeNull();
    });
    it("does not treat an independently hosted email as Google-authoritative", () => {
        const common = { sub: "123456", email_verified: true };
        expect(readGoogleProfile({ ...common, email: "pilot@gmail.com" })?.authoritative).toBe(true);
        expect(readGoogleProfile({ ...common, email: "pilot@business.example", hd: "business.example" })?.authoritative).toBe(true);
        expect(readGoogleProfile({ ...common, email: "pilot@business.example" })?.authoritative).toBe(false);
        expect(readGoogleProfile({ ...common, email: "pilot@business.example", hd: "other.example" })?.authoritative).toBe(false);
        expect(readGoogleProfile({ ...common, email: "pilot@gmail.com", email_verified: false })).toBeNull();
    });
    it("requires an explicit existing owner ID, exact origin, and a short future expiry for admin login", () => {
        const id = "b415790f-bd6f-4460-b2ce-e876fdfa658f";
        const owner = { id, email: GOOGLE_ADMIN_EMAIL, role: "BROKER" };
        const now = Date.parse("2026-12-08T00:00:00Z");
        const env = { ...config, MRNODE_GOOGLE_PILOT_EMAIL: GOOGLE_ADMIN_EMAIL,
            MRNODE_GOOGLE_ORIGIN: "https://mrnode.onrender.com", MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: id,
            MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-08T12:00:00Z" };
        expect(googleAuthConfig({ ...env, MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: "" }, now)).toBeNull();
        expect(googleAuthConfig({ ...env, MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-12T12:00:00Z" }, now)).toBeNull();
        expect(googleAuthConfig({ ...env, MRNODE_GOOGLE_ORIGIN: "https://example.test" }, now)).toBeNull();
        expect(googleAuthConfig(env, now + 12 * 3600 * 1000)).toBeNull();
        const scope = googleAuthConfig(env, now)!;
        expect(eligibleGoogleUser(owner, scope)).toBe(true);
        expect(eligibleGoogleUser({ ...owner, id: "not-the-owner" }, scope)).toBe(false);
        expect(eligibleGoogleUser(owner, { pilotEmail: GOOGLE_ADMIN_EMAIL })).toBe(false);
    });
    it("requires an explicit, matching effective Auth.js URL on the custom production origin", () => {
        const now = Date.parse("2026-12-10T15:00:00Z");
        const origin = "https://mrnode.brokerua.com";
        const legacy = "https://mrnode.onrender.com";
        const env = { ...config, MRNODE_GOOGLE_PILOT_EMAIL: GOOGLE_ADMIN_EMAIL,
            MRNODE_GOOGLE_BROKERUA_PILOT: "1", MRNODE_GOOGLE_BROKERUA_ID_PENDING: "new-test.apps.googleusercontent.com",
            MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "synthetic-new-secret", MRNODE_GOOGLE_ORIGIN: origin, MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: "b415790f-bd6f-4460-b2ce-e876fdfa658f",
            MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-11T15:00:00Z" };
        expect(googleAuthConfig(env, now)).toBeNull();
        expect(googleAuthConfig({ ...env, AUTH_URL: legacy, NEXTAUTH_URL: origin }, now)).toBeNull();
        expect(googleAuthConfig({ ...env, AUTH_URL: origin, NEXTAUTH_URL: legacy }, now)?.origin).toBe(origin);
        expect(googleAuthConfig({ ...env, NEXTAUTH_URL: origin + "/" }, now)?.origin).toBe(origin);
        for (const value of [`${origin}/login`, `${origin}?oauth=1`, `${origin}.example.test`, origin.replace("https", "http")]) {
            expect(googleAuthConfig({ ...env, AUTH_URL: value }, now)).toBeNull();
        }
        const selected = { ...env, AUTH_URL: origin };
        expect(googleAuthConfig({ ...selected, AUTH_GOOGLE_ID: undefined, AUTH_GOOGLE_SECRET: undefined }, now))
            .toMatchObject({ clientId: env.MRNODE_GOOGLE_BROKERUA_ID_PENDING, clientSecret: env.MRNODE_GOOGLE_BROKERUA_SECRET_PENDING });
        for (const override of [
            { MRNODE_GOOGLE_BROKERUA_PILOT: undefined }, { MRNODE_GOOGLE_BROKERUA_PILOT: "0" },
            { MRNODE_GOOGLE_BROKERUA_ID_PENDING: undefined }, { MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: undefined },
            { MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: " " },
        ]) expect(googleAuthConfig({ ...selected, ...override }, now)).toBeNull();
        expect(googleAuthConfig({ ...selected, AUTH_URL: legacy, MRNODE_GOOGLE_ORIGIN: legacy }, now))
            .toMatchObject({ origin: legacy, clientId: config.AUTH_GOOGLE_ID, clientSecret: config.AUTH_GOOGLE_SECRET });
        expect(googleAuthConfig({ ...selected, NODE_ENV: "test" }, now))
            .toMatchObject({ clientId: config.AUTH_GOOGLE_ID, clientSecret: config.AUTH_GOOGLE_SECRET });
    });
    it("separates public linking and registration, requires brand verification and working recovery configuration", () => {
        const env = { ...config, MRNODE_GOOGLE_ORIGIN: "https://mrnode.brokerua.com", NEXTAUTH_URL: "https://mrnode.brokerua.com",
            MRNODE_GOOGLE_BROKERUA_ID_PENDING: "new-test.apps.googleusercontent.com", MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "new-test-secret",
            MRNODE_GOOGLE_PILOT_EMAIL: undefined, MRNODE_GOOGLE_PUBLIC_LOGIN: "1", MRNODE_GOOGLE_PUBLIC_REGISTRATION: "1" };
        expect(googleAuthConfig(env)).toBeNull();
        const approved = { ...env, MRNODE_GOOGLE_BRAND_VERIFIED: "1" };
        expect(googleAuthConfig(approved)).toMatchObject({ publicLogin: true, publicRegistration: false });
        const recovery = { ...approved, MRNODE_PASSWORD_RESET_GOOGLE_SIGNUP: "1", MRNODE_PASSWORD_RESET_ORIGIN: env.MRNODE_GOOGLE_ORIGIN,
            MRNODE_INVITE_MAIL_KEY: "test-only", MRNODE_INVITE_MAIL_FROM: "test@example.test" };
        const active = googleAuthConfig(recovery)!;
        expect(canRegisterWithGoogle(active)).toBe(true);
        expect(googleAuthConfig({ ...recovery, MRNODE_GOOGLE_PUBLIC_REGISTRATION: "" })).toMatchObject({ publicLogin: true, publicRegistration: false });
        expect(googleAuthConfig({ ...recovery, MRNODE_GOOGLE_PUBLIC_LOGIN: "" })).toBeNull();
        expect(eligibleGoogleUser({ id: "ordinary", email: "user@gmail.com", role: "BROKER" }, active)).toBe(true);
        expect(eligibleGoogleUser({ id: "privileged", email: GOOGLE_ADMIN_EMAIL, role: "BROKER" }, active)).toBe(false);
    });
    it("rejects public configuration on the old host and never falls back to old credentials", () => {
        const canonical = "https://mrnode.brokerua.com";
        const active = {
            ...config, AUTH_URL: canonical, MRNODE_GOOGLE_ORIGIN: canonical,
            MRNODE_GOOGLE_PUBLIC_LOGIN: "1", MRNODE_GOOGLE_BRAND_VERIFIED: "1",
            MRNODE_GOOGLE_BROKERUA_ID_PENDING: "canonical.apps.googleusercontent.com",
            MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "canonical-fixture-secret",
            MRNODE_GOOGLE_PILOT_EMAIL: GOOGLE_ADMIN_EMAIL,
            MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-10T10:00:00Z",
            MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: "b415790f-bd6f-4460-b2ce-e876fdfa658f",
        };
        const now = Date.parse("2026-12-10T12:00:00Z");
        const effective = googleAuthConfig(active, now)!;
        expect(effective.publicLogin).toBe(true);
        expect(effective.clientId).toBe(active.MRNODE_GOOGLE_BROKERUA_ID_PENDING);
        expect(effective.adminPilotUserId).toBeUndefined();
        expect(eligibleGoogleUser({ id: "admin", email: GOOGLE_ADMIN_EMAIL, role: "ADMIN" }, effective)).toBe(false);
        expect(googleAuthConfig({ ...active, MRNODE_GOOGLE_ORIGIN: "https://mrnode.onrender.com" }, now)).toBeNull();
        expect(googleAuthConfig({ ...active, MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: undefined }, now)).toBeNull();
        expect(googleAuthConfig({ ...active, AUTH_URL: "https://mrnode.onrender.com", NEXTAUTH_URL: canonical }, now)).toBeNull();
    });
    it("explains next steps with internal routes and safe messages", () => {
        expect(googleErrorPath("link", "failed")).toBe("/dashboard/settings?google=failed#google-account");
        expect(googleErrorPath("register", "existing")).toBe("/register?google=existing");
        expect(googleMessage("existing")).toContain("у налаштуваннях");
        expect(googleMessage("toString")).toBeNull();
    });
});
