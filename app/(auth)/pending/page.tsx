"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import { Button, InfoBox, Spinner } from "@/components/ui/basic";
import { fmtDateTime } from "@/lib/shared/format";

/** Shown after a correct sign-in by a verified account that is not approved yet. No app data here. */
export default function PendingPage() {
  const router = useRouter();
  const [leaving, setLeaving] = useState(false);
  const r = useQuery({
    queryKey: ["pending-status"],
    queryFn: () => api<{ name: string; status: string; submittedAt: string; verifiedAt: string | null }>("/api/auth/pending"),
    retry: false,
    refetchInterval: 60_000,
  });

  async function signOut() {
    setLeaving(true);
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.replace("/login?signedout=1");
  }

  if (r.isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Spinner /> Loading...
      </div>
    );

  if (r.error || !r.data) {
    return (
      <div>
        <h2 className="text-[28px] font-bold tracking-tight text-ink">Please sign in</h2>
        <p className="mt-3 text-sm text-ink-2">Sign in again to check the status of your access request.</p>
        <Link href="/login" className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-[8px] bg-teal text-sm font-semibold text-white hover:bg-teal-dark">
          Sign in
        </Link>
      </div>
    );
  }

  const approved = r.data.status === "active";
  return (
    <div>
      <h2 className="text-[28px] font-bold tracking-tight text-ink">{approved ? "Access approved" : "Waiting for approval"}</h2>
      <p className="mt-1.5 text-sm text-muted">Hello {r.data.name}.</p>
      <div className="mt-6">
        {approved ? (
          <InfoBox tone="success" icon="check">
            Your access was approved. Sign in again to open Acoustic Sense.
          </InfoBox>
        ) : (
          <InfoBox tone="info" icon="lock">
            Your request is waiting for administrator approval. You will get an email as soon as it is reviewed. Until then no plant data is available.
          </InfoBox>
        )}
      </div>
      <dl className="mt-5 space-y-2 text-sm">
        <div className="flex justify-between gap-4">
          <dt className="text-muted">Request submitted</dt>
          <dd className="font-semibold text-ink tabular">{fmtDateTime(r.data.submittedAt)}</dd>
        </div>
        {r.data.verifiedAt && (
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Email verified</dt>
            <dd className="font-semibold text-ink tabular">{fmtDateTime(r.data.verifiedAt)}</dd>
          </div>
        )}
      </dl>
      <Button variant={approved ? "primary" : "secondary"} className="mt-7 h-11 w-full" loading={leaving} onClick={approved ? () => router.replace("/login?approved=1") : signOut}>
        {approved ? "Sign in" : "Sign out"}
      </Button>
    </div>
  );
}
