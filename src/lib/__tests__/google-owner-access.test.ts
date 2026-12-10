import { describe, expect, it } from "vitest";
import { eligibleGoogleUser, googleAuthConfig, GOOGLE_ADMIN_CUSTOM_ORIGIN, GOOGLE_ADMIN_EMAIL } from "../google-auth-policy";

const ownerId = "b415790f-bd6f-4460-b2ce-e876fdfa658f";
const env = {
    AUTH_SECRET: "test-only-000000000000000000000000000000000000",
    NODE_ENV: "production",
    NEXTAUTH_URL: GOOGLE_ADMIN_CUSTOM_ORIGIN,
    MRNODE_GOOGLE_ORIGIN: GOOGLE_ADMIN_CUSTOM_ORIGIN,
    MRNODE_GOOGLE_PILOT_EMAIL: GOOGLE_ADMIN_EMAIL,
    MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: ownerId,
    MRNODE_GOOGLE_ADMIN_PILOT_UNTIL: "2026-12-09T10:00:00Z",
    MRNODE_GOOGLE_BROKERUA_ID_PENDING: "test.apps.googleusercontent.com",
    MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "not-a-real-secret",
    MRNODE_GOOGLE_BRAND_VERIFIED: "1",
    MRNODE_GOOGLE_PUBLIC_LOGIN: "1",
    MRNODE_GOOGLE_BROKERUA_PILOT: "1",
    MRNODE_GOOGLE_ADMIN_OWNER_ENABLED: "1",
};
const now = Date.parse("2026-12-10T12:00:00Z");

describe("ongoing login for the already linked owner", () => {
    it("enables only the exact owner id and verified work email after the old pilot expires", () => {
        const config = googleAuthConfig(env, now)!;
        expect(config.adminOwnerLogin).toBe(true);
        expect(config.adminPilotUntil).toBeUndefined();
        expect(eligibleGoogleUser({ id: ownerId, email: GOOGLE_ADMIN_EMAIL, role: "BROKER" }, config)).toBe(true);
        expect(eligibleGoogleUser({ id: "another-id", email: GOOGLE_ADMIN_EMAIL, role: "ADMIN" }, config)).toBe(false);
        expect(eligibleGoogleUser({ id: ownerId, email: "other@example.com", role: "ADMIN" }, config)).toBe(false);
    });
    it("fails closed without explicit enablement, exact UUID, canonical hostname or verified provider", () => {
        const d = [
            { MRNODE_GOOGLE_ADMIN_OWNER_ENABLED: "0" },
            { MRNODE_GOOGLE_ADMIN_PILOT_USER_ID: "bad-id" },
            { MRNODE_GOOGLE_PILOT_EMAIL: "other@example.com" },
            { MRNODE_GOOGLE_ORIGIN: "https://mrnode.onrender.com" },
            { MRNODE_GOOGLE_BRAND_VERIFIED: "0" },
            { MRNODE_GOOGLE_BROKERUA_PILOT: "0" },
            { MRNODE_GOOGLE_BROKERUA_SECRET_PENDING: "" },
        ];
        for (const override of d) expect(googleAuthConfig({ ...env, ...override }, now)?.adminOwnerLogin ?? false).toBe(false);
    });
});
