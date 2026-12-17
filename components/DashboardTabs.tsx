"use client";

import { useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api } from "@/convex/_generated/api";

const TABS = [
  { href: "/dashboard", label: "All tools" },
  { href: "/dashboard/my-listings", label: "My listings" },
  { href: "/dashboard/my-requests", label: "My requests" },
  { href: "/dashboard/incoming", label: "Incoming" },
];

export function DashboardTabs() {
  const pathname = usePathname();
  const me = useQuery(api.users.me, {});
  const links = [...TABS];
  if (me?.role === "admin") {
    links.push({ href: "/admin", label: "Admin" });
  }
  return (
    <nav className="tabs" aria-label="Dashboard sections">
      {links.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          className={pathname === tab.href ? "active" : undefined}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
