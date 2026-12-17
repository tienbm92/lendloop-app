"use client";

import { Authenticated, AuthLoading } from "convex/react";
import type { ReactNode } from "react";
import { DashboardTabs } from "@/components/DashboardTabs";
import { ProfileSync } from "@/components/ProfileSync";
import { Loading } from "@/components/ui";

/**
 * Middleware (clerkMiddleware) already redirects unauthenticated visitors
 * away from /dashboard. `Authenticated` additionally waits until Convex has
 * accepted the Clerk JWT, so the pages below never run their queries without
 * a session (which used to surface as an error page on the very first load).
 */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <main>
      <ProfileSync />
      <DashboardTabs />
      <AuthLoading>
        <Loading label="Signing you in…" />
      </AuthLoading>
      <Authenticated>{children}</Authenticated>
    </main>
  );
}
