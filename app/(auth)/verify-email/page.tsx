"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/client/api";
import { InfoBox, Spinner } from "@/components/ui/basic";

export default function VerifyEmailPage() {
  const token = useSearchParams().get("token") ?? "";
  // useQuery de-duplicates, so the single-use token is submitted exactly once (also in Strict Mode).
  const r = useQuery({
    queryKey: ["verify-email", token],
    queryFn: () => api<{ ok: true }>("/api/auth/verify-email", { body: { token } }),
    retry: false,
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    enabled: token.length > 0,
  });

  if (token && r.isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Spinner /> Verifying your email...
      </div>
    );

  if (r.data?.ok) {
    return (
      <div>
        <h2 className="text-[28px] font-bold tracking-tight text-ink">Email verified</h2>
        <div className="mt-6">
          <InfoBox tone="success" icon="check">
            Email verified. Your request is waiting for administrator approval.
          </InfoBox>
        </div>
        <p className="mt-4 text-sm text-ink-2">We will email you when an administrator approves your access. Until then you cannot see any plant data.</p>
        <Link href="/login" className="mt-6 inline-flex h-11 w-full items-center justify-center rounded-[8px] bg-teal text-sm font-semibold text-white hover:bg-teal-dark">
          Back to sign in
        </Link>
      </div>
    );
  }

  const reason = !token ? "invalid" : r.error instanceof ApiError ? ((r.error.data.reason as string) ?? "invalid") : "invalid";
  return (
    <div>
      <h2 className="text-[28px] font-bold tracking-tight text-ink">{reason === "expired" ? "Link expired" : "Link not valid"}</h2>
      <div className="mt-6">
        <InfoBox tone="danger" icon="alert">
          {reason === "expired"
            ? "This verification link has expired. Links are valid for 24 hours."
            : reason === "used"
              ? "This verification link has already been used or was replaced by a newer one."
              : r.error instanceof ApiError && r.error.status === 429
                ? r.error.message
                : "This verification link is invalid. Make sure you copied the full link."}
        </InfoBox>
      </div>
      <div className="mt-6 flex flex-col gap-3">
        <Link href="/signup/sent" className="inline-flex h-11 items-center justify-center rounded-[8px] bg-teal text-sm font-semibold text-white hover:bg-teal-dark">
          Request a new link
        </Link>
        <Link href="/login" className="text-center text-[13px] font-semibold text-teal hover:underline">
          Back to sign in
        </Link>
      </div>
    </div>
  );
}
