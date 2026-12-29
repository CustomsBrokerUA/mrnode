import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Deliberately staged: no restrictions on scripts, workers, form redirects
          // or fetch destinations yet. Preserve Next bootstrap, Google OAuth and
          // the owner-only HTTP loopback helper; do not upgrade its requests.
          { key: "Content-Security-Policy", value: "base-uri 'self'; frame-ancestors 'none'; object-src 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // Later matching rules preserve the existing stricter native-download
        // error-page policy (also emitted by the route itself).
        source: "/api/admin/backups/download",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      ...(process.env.NODE_ENV === "production" ? [{
        source: "/:path*",
        has: [{ type: "host" as const, value: "mrnode\\.brokerua\\.com" }],
        // Only the verified HTTPS custom host; a short first-stage lifetime.
        // No preload, no subdomains, no HSTS for localhost or alternate hosts.
        headers: [{ key: "Strict-Transport-Security", value: "max-age=86400" }],
      }] : []),
    ];
  },
  // ExcelJS is server-only. Keep its Node dependency resolution for optional readers.
  serverExternalPackages: ["pdfkit", "exceljs"],
  outputFileTracingIncludes: {
    "/api/archive/pdf/\\[id\\]": ["./assets/declaration-pdf/*.ttf", "./assets/declaration-pdf/*.txt"],
  },
};

export default nextConfig;
