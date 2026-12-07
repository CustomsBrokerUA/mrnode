import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pdfkit"],
  outputFileTracingIncludes: {
    "/api/archive/pdf/\\[id\\]": ["./assets/declaration-pdf/*.ttf"],
  },
};

export default nextConfig;
