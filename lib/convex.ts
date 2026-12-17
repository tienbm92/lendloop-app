import { ConvexReactClient } from "convex/react";

/**
 * A single client-side connection to the Convex deployment.
 *
 * Falls back to the local development deployment (`npx convex dev`) so the
 * app boots during local work without env files. In production
 * NEXT_PUBLIC_CONVEX_URL must point at the real deployment.
 */
const convexUrl =
  process.env.NEXT_PUBLIC_CONVEX_URL ?? "http://127.0.0.1:3210";

export const convex = new ConvexReactClient(convexUrl);
