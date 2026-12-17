"use client";

import { useUser } from "@clerk/nextjs";
import { useMutation } from "convex/react";
import { useEffect, useRef } from "react";
import { api } from "@/convex/_generated/api";

/**
 * Keeps the server-side profile row's display name in sync with Clerk after
 * sign-in. Failures are non-fatal: the row is also created lazily on the
 * user's first write (see convex/lib/auth.ts).
 */
export function ProfileSync() {
  const { user, isLoaded } = useUser();
  const ensureMe = useMutation(api.users.ensureMe);
  const syncedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!isLoaded || user === null) {
      return;
    }
    const key = `${user.id}:${user.fullName ?? ""}`;
    if (syncedFor.current === key) {
      return;
    }
    syncedFor.current = key;
    ensureMe({ displayName: user.fullName ?? undefined }).catch(() => {
      // Best-effort name sync; the next interaction will provision the row.
      syncedFor.current = null;
    });
  }, [isLoaded, user, ensureMe]);

  return null;
}
