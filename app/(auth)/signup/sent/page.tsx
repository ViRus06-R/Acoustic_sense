"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { Button, InfoBox } from "@/components/ui/basic";
import { Input } from "@/components/ui/form";
import { SIGNUP_EMAIL_KEY } from "@/components/app/signup-form";

const COOLDOWN = 60;

export default function SignupSentPage() {
  // The address comes from this tab's sessionStorage (not the URL), so it never lands in logs or history.
  const [email, setEmail] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [left, setLeft] = useState(0);
  const [msg, setMsg] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const saved = sessionStorage.getItem(SIGNUP_EMAIL_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read a browser-only value after mount
    setEmail(saved);
    if (saved) setLeft(COOLDOWN); // the first email was just sent
  }, []);

  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);

  async function resend(addr: string) {
    setLoading(true);
    setMsg(null);
    try {
      const r = await api<{ message: string; cooldown: number }>("/api/auth/signup/resend", { body: { email: addr } });
      setMsg({ tone: "success", text: r.message });
      setLeft(r.cooldown ?? COOLDOWN);
      if (!email) {
        sessionStorage.setItem(SIGNUP_EMAIL_KEY, addr.trim().toLowerCase());
        setEmail(addr.trim().toLowerCase());
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 429) setLeft(Number(e.data.retryAfter) || COOLDOWN);
      setMsg({ tone: "danger", text: e instanceof ApiError ? e.message : "Could not send the email." });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <h2 className="text-[28px] font-bold tracking-tight text-ink">Check your email</h2>
      {email ? (
        <p className="mt-3 text-sm leading-6 text-ink-2">
          We sent a verification link to <span className="font-semibold text-ink">{email}</span>. Open it within 24 hours to confirm your address. An administrator then reviews your request.
        </p>
      ) : (
        <p className="mt-3 text-sm leading-6 text-ink-2">Enter the email you signed up with and we will send a new verification link.</p>
      )}
      <div className="mt-6 space-y-4">
        {!email && <Input label="Work email" type="email" autoComplete="email" value={typed} onChange={(e) => setTyped(e.target.value)} className="h-11" />}
        {msg && (
          <InfoBox tone={msg.tone} icon={msg.tone === "success" ? "check" : "alert"}>
            {msg.text}
          </InfoBox>
        )}
        <Button variant={email ? "secondary" : "primary"} className="h-11 w-full" loading={loading} disabled={left > 0 || (!email && !typed.includes("@"))} onClick={() => resend(email ?? typed)}>
          {left > 0 ? `Resend email in ${left}s` : email ? "Resend email" : "Send verification link"}
        </Button>
        <p className="text-[13px] text-muted">Did not get it? Check your spam folder. The link can be used once. (In local development, emails are saved in the dev-mail folder.)</p>
        <div className="text-center">
          <Link href="/login" className="text-[13px] font-semibold text-teal hover:underline">
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
