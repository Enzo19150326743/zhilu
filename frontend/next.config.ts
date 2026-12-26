import type { NextConfig } from "next";

// Only the Windows download uses static files. Keep the normal Next server for development.
const nextConfig: NextConfig = process.env.ZHILU_EXPORT === "1" ? { output: "export" } : {};

export default nextConfig;
