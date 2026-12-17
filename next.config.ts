import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Clerk (auth) and Convex (data) integrate through their own providers and
  // middleware; no custom Next.js config is needed for this app.
};

export default nextConfig;
