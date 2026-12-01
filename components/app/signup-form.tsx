"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/client/api";
import { Button, InfoBox, Spinner } from "@/components/ui/basic";
import { Checkbox, Input, PasswordInput, StrengthMeter, Textarea } from "@/components/ui/form";
import { checkPasswordPolicy, DEFAULT_POLICY, type PasswordPolicy } from "@/lib/shared/password";

export const SIGNUP_EMAIL_KEY = "as.signupEmail";
const NOTE_MAX = 300;

interface FormInfo {
  mode: "request" | "invite";
  sites: { id: number; name: string }[];
  formToken: string;
}

export function SignupForm() {
  const router = useRouter();
  const info = useQuery({ queryKey: ["signup-form"], queryFn: () => api<FormInfo>("/api/auth/signup"), staleTime: Infinity, retry: false });
  const branding = useQuery({ queryKey: ["branding"], queryFn: () => api<{ passwordPolicy: PasswordPolicy }>("/api/public/branding") });
  const policy = branding.data?.passwordPolicy ?? DEFAULT_POLICY;
  const [v, setV] = useState({ name: "", email: "", password: "", confirm: "", sites: [] as number[], note: "", ack: false, inviteCode: "", website: "" });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const ctx = { email: v.email, name: v.name };
  const policyOk = checkPasswordPolicy(v.password, policy, ctx).ok;
  const mismatch = v.confirm.length > 0 && v.password !== v.confirm;
  const invite = info.data?.mode === "invite";
  const canSubmit = v.name.trim().length >= 2 && v.email.includes("@") && policyOk && v.password === v.confirm && v.ack && (!invite || v.inviteCode.trim().length > 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !info.data) return;
    setLoading(true);
    setError(null);
    setFields({});
    try {
      await api("/api/auth/signup", {
        body: {
          name: v.name,
          email: v.email,
          password: v.password,
          sites: v.sites,
          note: v.note,
          ack: v.ack,
          inviteCode: invite ? v.inviteCode : undefined,
          website: v.website,
          formToken: info.data.formToken,
        },
      });
      sessionStorage.setItem(SIGNUP_EMAIL_KEY, v.email.trim().toLowerCase());
      router.push("/signup/sent");
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
        if (err.message.includes("form expired")) info.refetch();
      } else setError("Could not send your request.");
    } finally {
      setLoading(false);
    }
  }

  if (info.isPending)
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Spinner /> Loading...
      </div>
    );
  if (info.error)
    return (
      <InfoBox tone="danger" icon="alert">
        Sign-up is not available right now. <Link href="/login" className="font-semibold text-teal hover:underline">Back to sign in</Link>
      </InfoBox>
    );

  return (
    <div>
      <h2 className="text-[28px] font-bold tracking-tight text-ink">Request access</h2>
      <p className="mt-1.5 text-sm text-muted">An administrator reviews every request and decides your role and site access.</p>
      <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
        {/* Honeypot: hidden from people and screen readers; bots that fill every field are ignored. */}
        <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
          <label>
            Website
            <input tabIndex={-1} autoComplete="off" value={v.website} onChange={(e) => setV({ ...v, website: e.target.value })} name="website" />
          </label>
        </div>
        <Input label="Full name" autoComplete="name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} error={fields.name} className="h-11" maxLength={80} />
        <Input label="Work email" type="email" autoComplete="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} error={fields.email} className="h-11" maxLength={254} />
        <PasswordInput label="Password" value={v.password} onChange={(p) => setV({ ...v, password: p })} autoComplete="new-password" error={fields.password} />
        <StrengthMeter password={v.password} policy={policy} context={ctx} />
        <PasswordInput label="Confirm password" value={v.confirm} onChange={(p) => setV({ ...v, confirm: p })} autoComplete="new-password" error={mismatch ? "Passwords do not match" : undefined} />
        {invite && (
          <Input label="Invite code" value={v.inviteCode} onChange={(e) => setV({ ...v, inviteCode: e.target.value.toUpperCase() })} error={fields.inviteCode} className="h-11 font-mono tracking-wider" placeholder="XXXX-XXXX-XXXX" maxLength={20} hint="Sign-up is by invitation. Ask your administrator for a code." />
        )}
        {info.data.sites.length > 0 && (
          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold text-ink-2">
              Requested site access <span className="font-normal text-muted">(optional)</span>
            </legend>
            <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
              {info.data.sites.map((s) => (
                <Checkbox key={s.id} label={s.name} checked={v.sites.includes(s.id)} onChange={(c) => setV({ ...v, sites: c ? [...v.sites, s.id] : v.sites.filter((x) => x !== s.id) })} />
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">A suggestion for the administrator. Access is only granted on approval.</p>
          </fieldset>
        )}
        <Textarea
          label={
            <>
              Why do you need access? <span className="font-normal text-muted">(optional)</span>
            </>
          }
          value={v.note}
          onChange={(e) => setV({ ...v, note: e.target.value.slice(0, NOTE_MAX) })}
          maxLength={NOTE_MAX}
          rows={3}
          error={fields.note}
          hint={`${v.note.length}/${NOTE_MAX}`}
        />
        <Checkbox label="I understand this system monitors industrial equipment and access is logged" checked={v.ack} onChange={(c) => setV({ ...v, ack: c })} />
        {fields.ack && <p className="text-xs font-medium text-danger-dark">{fields.ack}</p>}
        {error && !Object.keys(fields).some((k) => ["name", "email", "password", "inviteCode", "note"].includes(k)) && (
          <InfoBox tone="danger" icon="alert">
            {error}
          </InfoBox>
        )}
        <Button type="submit" className="h-11 w-full" loading={loading} disabled={!canSubmit}>
          Request access
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-ink-2">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-teal hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
