import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  eslint: { ignoreDuringBuilds: true },
  poweredByHeader: false,
  // 모노레포 루트 (Vercel 빌드 추적 범위)
  outputFileTracingRoot: path.join(__dirname, "../.."),
};

export default nextConfig;
