"use client";

import type { ReactNode } from "react";

/** Shared presentational bits: loading / error / empty states. */

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="notice" role="status">
      {label}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="notice error" role="alert">
      {message}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`badge ${status}`}>
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}
