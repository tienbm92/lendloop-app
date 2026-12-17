"use client";

import { SignInButton, UserButton, useAuth } from "@clerk/nextjs";
import Link from "next/link";

export function SiteHeader() {
  const { isLoaded, isSignedIn } = useAuth();
  return (
    <header className="site-header">
      <Link href="/" className="brand">
        LendLoop
      </Link>
      <div className="row">
        {isLoaded && !isSignedIn && (
          <SignInButton mode="modal">
            <button type="button" className="secondary">
              Sign in
            </button>
          </SignInButton>
        )}
        {isLoaded && isSignedIn && (
          <>
            <Link href="/dashboard" className="btn secondary">
              Board
            </Link>
            <UserButton />
          </>
        )}
      </div>
    </header>
  );
}
