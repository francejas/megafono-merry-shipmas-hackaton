import type { NextConfig } from "next";
import { devOriginsFrom } from "./src/config/dev-origins";

const nextConfig: NextConfig = {
  /* config options here */
  // Next carga .env antes de leer este archivo, así que PUBLIC_BASE_URL ya está disponible.
  allowedDevOrigins: devOriginsFrom(process.env.PUBLIC_BASE_URL),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
