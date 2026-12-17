"use client";

import { useEffect } from "react";

/**
 * App-level error boundary. Convex client hooks throw here when a query or
 * mutation fails (e.g. the deployment rejects an expired session), so users
 * see a readable state instead of a blank page.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main>
      <div className="notice error" role="alert">
        <h3>Something went wrong</h3>
        <p>{error.message}</p>
        <button type="button" onClick={reset}>
          Try again
        </button>
      </div>
    </main>
  );
}
