"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

type Me = {
  configured: boolean;
  identity: { verified: true; simulated: boolean; name: string; picture: string | null } | { verified: false; reason: string };
};

export function AuthButton() {
  const path = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    fetch("/api/auth/me", { cache: "no-store" })
      .then((res) => res.json())
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  if (!me) return <span className="auth-chip muted">…</span>;

  if (me.identity.verified) {
    const { name, picture, simulated } = me.identity;
    return (
      <span className="auth-chip">
        {picture ? <img src={picture} alt="" width={22} height={22} /> : <VercelMark />}
        <span>{simulated ? "Local dev (not signed in)" : name}</span>
        {!simulated ? (
          <button
            type="button"
            onClick={() => fetch("/api/auth/signout", { method: "POST" }).then(() => window.location.reload())}
          >
            Sign out
          </button>
        ) : null}
      </span>
    );
  }

  if (!me.configured) return <span className="auth-chip muted" title="Set NEXT_PUBLIC_VERCEL_APP_CLIENT_ID, VERCEL_APP_CLIENT_SECRET, SESSION_SECRET">Sign-in not configured</span>;

  return (
    <a className="auth-signin" href={`/api/auth/signin?returnTo=${encodeURIComponent(path || "/")}`}>
      <VercelMark /> Sign in with Vercel
    </a>
  );
}

function VercelMark() {
  return (
    <svg width="14" height="14" viewBox="0 0 76 65" aria-hidden="true">
      <path d="M37.5 0L75 65H0L37.5 0Z" fill="currentColor" />
    </svg>
  );
}
