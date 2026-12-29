// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "../../next.config";

const canonical = "https://mrnode.brokerua.com";
const baseCsp = "base-uri 'self'; frame-ancestors 'none'; object-src 'none'";

async function headersFor(url: string) {
  return (await unstable_getResponseFromNextConfig({ url, nextConfig })).headers;
}

describe("MRNode security headers", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["/", "/login", "/auth/google/finish", "/api/auth/callback/google", "/dashboard/admin/backups", "/api/wake-ready", "/mrnode-wake-sw.js", "/_next/static/fixture.js"])(
    "adds compatible baseline protection for %s",
    async (path) => {
      vi.stubEnv("NODE_ENV", "production");
      const headers = await headersFor(canonical + path);
      expect(headers.get("content-security-policy")).toBe(baseCsp);
      expect(headers.get("x-frame-options")).toBe("DENY");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
      // Never force the HTTP loopback helper to HTTPS, block Next bootstrap/service
      // workers, or constrain the top-level Google redirect with this staged CSP.
      expect(headers.get("content-security-policy")).not.toMatch(/default-src|script-src|connect-src|worker-src|form-action|upgrade-insecure-requests/);
      expect(headers.get("permissions-policy")).not.toMatch(/local-network|publickey-credentials/);
    }
  );

  it("preserves stricter native backup error-page restrictions", async () => {
    const headers = await headersFor(canonical + "/api/admin/backups/download");
    expect(headers.get("content-security-policy")).toBe("default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("uses bounded HSTS only on the verified canonical production host", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await headersFor(canonical)).get("strict-transport-security")).toBe("max-age=86400");
    for (const origin of ["https://mrnode.onrender.com", "https://mrnode.brokerua.com.example.invalid", "https://mrnodeXbrokeruaYcom", "http://127.0.0.1:3000"]) {
      expect((await headersFor(origin)).get("strict-transport-security")).toBeNull();
    }
    vi.stubEnv("NODE_ENV", "development");
    expect((await headersFor(canonical)).get("strict-transport-security")).toBeNull();
  });

  it("does not advertise the application framework", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
