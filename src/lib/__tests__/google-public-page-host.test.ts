import { describe, expect, it } from "vitest";
import { GOOGLE_ADMIN_CUSTOM_ORIGIN, showGoogleOnPageHost } from "../google-auth-policy";

describe("public Google buttons", () => {
    const config = { publicLogin: true, origin: GOOGLE_ADMIN_CUSTOM_ORIGIN };
    it("shows the control on the direct or forwarded canonical host", () => {
        expect(showGoogleOnPageHost(config, "mrnode.brokerua.com", null)).toBe(true);
        expect(showGoogleOnPageHost(config, "mrnode.onrender.com", "mrnode.brokerua.com")).toBe(true);
    });
    it("hides the control on the legacy host and rejects ambiguous host lists", () => {
        expect(showGoogleOnPageHost(config, "mrnode.onrender.com", null)).toBe(false);
        expect(showGoogleOnPageHost(config, "mrnode.brokerua.com", "mrnode.onrender.com")).toBe(false);
        expect(showGoogleOnPageHost(config, "mrnode.brokerua.com", "mrnode.brokerua.com, mrnode.onrender.com")).toBe(false);
    });
    it("leaves isolated pilots and ordinary password UI outside the public rules", () => {
        expect(showGoogleOnPageHost({ ...config, publicLogin: false }, "mrnode-google-pilot.onrender.com", null)).toBe(true);
    });
});
