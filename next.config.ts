import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["@meteora-ag/dlmm", "@meteora-ag/dlmm-pro-sdk", "@coral-xyz/anchor"],
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
};

export default config;
