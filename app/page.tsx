"use client";

import { SignInButton, useAuth } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@/convex/_generated/api";
import { EmptyState, Loading } from "@/components/ui";
import { categoryLabel } from "@/lib/labels";

/**
 * Public landing + read-only board. The query behind it (`listAvailablePublic`)
 * intentionally returns nothing but `name` and `category` — visitors cannot
 * learn who owns what, how many tools exist, or any ids, before signing in.
 */
export default function HomePage() {
  const tools = useQuery(api.tools.listAvailablePublic, {});
  const { isLoaded, isSignedIn } = useAuth();

  return (
    <main>
      <section className="hero">
        <h1>LendLoop</h1>
        <p>Borrow what you need. Lend what you don&apos;t.</p>
        {isLoaded && !isSignedIn && (
          <SignInButton mode="modal">
            <button type="button">Sign in to lend or borrow</button>
          </SignInButton>
        )}
        {isLoaded && isSignedIn && (
          <Link href="/dashboard" className="btn">
            Open the board
          </Link>
        )}
      </section>

      <h2 className="page-title">Available on the street</h2>
      {tools === undefined ? (
        <Loading label="Loading the board…" />
      ) : tools.length === 0 ? (
        <EmptyState>
          Nothing available yet. Be the first — sign in and list a tool.
        </EmptyState>
      ) : (
        <div className="grid-public">
          {tools.map((tool, index) => (
            <div className="card" key={`${tool.name}-${index}`}>
              <h3>{tool.name}</h3>
              <p className="meta">{categoryLabel(tool.category)}</p>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
