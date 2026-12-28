import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // ExcelJS is server-only. Keep its Node dependency resolution for optional readers.
  serverExternalPackages: ["pdfkit", "exceljs"],
  outputFileTracingIncludes: {
    "/api/archive/pdf/\\[id\\]": ["./assets/declaration-pdf/*.ttf", "./assets/declaration-pdf/*.txt"],
  },
};

export default nextConfig;
