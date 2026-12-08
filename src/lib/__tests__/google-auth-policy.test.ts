import { describe, expect, it } from "vitest";
import { googleAuthConfig, googleErrorPath, googleMessage, readGoogleProfile } from "../google-auth-policy";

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
    it("explains next steps with internal routes and safe messages", () => {
        expect(googleErrorPath("link", "failed")).toBe("/dashboard/settings?google=failed#google-account");
        expect(googleErrorPath("register", "existing")).toBe("/register?google=existing");
        expect(googleMessage("existing")).toContain("у налаштуваннях");
        expect(googleMessage("toString")).toBeNull();
    });
});
