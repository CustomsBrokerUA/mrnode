// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGoogleIntent, writeGoogleIntent, clearGoogleIntent } from "../google-auth-intent";

const { records, get, set } = vi.hoisted(() => {
    const records = new Map<string, { value: string; options: Record<string, unknown> }>();
    return {
        records,
        get: (key: string) => records.get(key),
        set: (key: string, value: string, options: Record<string, unknown>) => records.set(key, { value, options }),
    };
});
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get, set }) }));

describe("binding the Google callback to the initiating action", () => {
    beforeEach(() => {
        records.clear();
        vi.stubEnv("AUTH_GOOGLE_ID", "fixture.apps.googleusercontent.com");
        vi.stubEnv("AUTH_GOOGLE_SECRET", "fixture");
        vi.stubEnv("AUTH_SECRET", "fixture-long-session-secret-for-tests");
        vi.stubEnv("MRNODE_GOOGLE_PILOT_EMAIL", "pilot@example.test");
        vi.stubEnv("MRNODE_GOOGLE_ORIGIN", "https://app.example.test");
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

    it("keeps context private and only matches the state of the initiating request", async () => {
        const invite = "c".repeat(64);
        expect(await readGoogleIntent("fixture-state")).toBeNull();
        expect(await writeGoogleIntent({ mode: "register", invite }, "fixture-state")).toBe(true);
        const cookie = records.get("__Host-mrnode-google-intent");
        expect(cookie?.options).toMatchObject({ sameSite: "lax", httpOnly: true, secure: true, path: "/" });
        expect(cookie?.value).not.toContain(invite);
        expect(await readGoogleIntent("not-the-state")).toBeNull();
        expect(await readGoogleIntent("fixture-state")).toMatchObject({ mode: "register", invite });
        await clearGoogleIntent();
        expect(await readGoogleIntent("fixture-state")).toBeNull();
    });
    it("does not accept an expired context even if the cookie is still present", async () => {
        vi.useFakeTimers();
        await writeGoogleIntent({ mode: "login" }, "state");
        vi.advanceTimersByTime(301_000);
        expect(await readGoogleIntent("state")).toBeNull();
    });
});
