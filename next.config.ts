import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["@meteora-ag/dlmm", "@meteora-ag/dlmm-pro-sdk", "@coral-xyz/anchor"],
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
};

export default config;
