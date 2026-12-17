"use client";

import { useMutation } from "convex/react";
import type { FunctionArgs, FunctionReference } from "convex/server";
import { useCallback, useState } from "react";

/**
 * Small wrapper around `useMutation` that tracks per-row busy state and turns
 * server-side rule errors (thrown by Convex mutations) into a readable
 * message. Keeping this in one place means every button in the app handles
 * "in-flight" and "failed" the same way.
 */
export function useCall<Ref extends FunctionReference<"mutation", "public">>(
  mutationRef: Ref,
) {
  const mutate = useMutation(mutationRef);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (args: FunctionArgs<Ref>, key = "default"): Promise<boolean> => {
      setBusyKey(key);
      setError(null);
      try {
        await mutate(args);
        return true;
      } catch (thrown) {
        setError(thrown instanceof Error ? thrown.message : String(thrown));
        return false;
      } finally {
        setBusyKey(null);
      }
    },
    [mutate],
  );

  return { call, busyKey, error };
}
