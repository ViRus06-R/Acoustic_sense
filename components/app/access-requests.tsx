"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/client/api";
import { Avatar, Button, Card, InfoBox, Pill, RoleChip } from "@/components/ui/basic";
import { EmptyState, ErrorState, Table, TableSkeleton } from "@/components/ui/data";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/form";
import { Modal } from "@/components/ui/overlay";
import { useToast } from "@/components/ui/toast";
import { fmtDateTime, relativeTime } from "@/lib/shared/format";
import type { NotifyVia, Role } from "@/lib/shared/domain";
import type { SiteItem } from "@/lib/client/types";

export interface RequestRow {
  id: number;
  name: string;
  email: string;
  status: "pending_verification" | "pending_approval";
  createdVia: string;
  emailVerified: boolean;
  note: string;
  requestedAt: string;
  verifiedAt: string | null;
  requestedSiteIds: number[];
  requestedSites: string[];
  inviteRole: Role | null;
  inviteSiteIds: number[] | null;
}

export function usePendingRequests() {
  return useQuery({ queryKey: ["pending-requests"], queryFn: () => api<{ items: RequestRow[]; waiting: number }>("/api/users/requests") });
}

export function RequestsPanel({ sites, mode }: { sites: SiteItem[]; mode: "off" | "request" | "invite" | undefined }) {
  const q = usePendingRequests();
  const [approving, setApproving] = useState<RequestRow | null>(null);
  const [rejecting, setRejecting] = useState<RequestRow | null>(null);

  return (
    <div className="space-y-4">
      {mode === "off" && (
        <InfoBox tone="warning" icon="info">
          Self-registration is Off (Settings &gt; Security). The sign-up page returns 404, so no new requests can arrive.
        </InfoBox>
      )}
      <Card title="Pending requests" subtitle="People who asked for access. Signing up grants nothing: you choose the role and sites when approving." bodyClassName="p-0">
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <TableSkeleton rows={3} cols={6} />
        ) : q.data.items.length === 0 ? (
          <EmptyState title="No pending requests" body="New sign-up requests appear here after the person verifies their email." icon="users" />
        ) : (
          <Table
            rows={q.data.items}
            rowKey={(r) => r.id}
            columns={[
              {
                key: "name",
                header: "Name",
                render: (r) => (
                  <span className="flex items-center gap-2.5">
                    <Avatar name={r.name} size={30} />
                    <span className="font-semibold text-ink">{r.name}</span>
                  </span>
                ),
              },
              { key: "email", header: "Email", render: (r) => <span className="text-ink-2">{r.email}</span> },
              {
                key: "verified",
                header: "Email verified",
                render: (r) => (r.emailVerified ? <Pill tone="success">Verified</Pill> : <Pill tone="warning">Not yet</Pill>),
              },
              { key: "sites", header: "Requested sites", render: (r) => <span className="text-[13px] text-ink-2">{r.requestedSites.join(", ") || "-"}</span> },
              {
                key: "note",
                header: "Note",
                render: (r) => (
                  <span className="line-clamp-2 max-w-[260px] text-[13px] text-ink-2" title={r.note}>
                    {r.note || "-"}
                  </span>
                ),
              },
              {
                key: "at",
                header: "Requested",
                render: (r) => (
                  <span className="whitespace-nowrap text-[13px] text-ink-2" title={fmtDateTime(r.requestedAt)}>
                    {relativeTime(r.requestedAt)}
                    {r.createdVia === "invite" && <span className="block text-[11.5px] text-info-ink">via invite</span>}
                  </span>
                ),
              },
              {
                key: "act",
                header: <span className="sr-only">Actions</span>,
                align: "right",
                render: (r) => (
                  <span className="flex justify-end gap-3 text-[13px] font-semibold">
                    <button className="text-teal hover:underline disabled:text-muted disabled:no-underline" disabled={!r.emailVerified} title={r.emailVerified ? undefined : "Waiting for the person to verify their email"} onClick={() => setApproving(r)}>
                      Approve
                    </button>
                    <button className="text-danger-dark hover:underline" onClick={() => setRejecting(r)}>
                      Reject
                    </button>
                  </span>
                ),
              },
            ]}
          />
        )}
      </Card>
      <InvitesCard sites={sites} mode={mode} />
      <ApproveModal row={approving} sites={sites} onClose={() => setApproving(null)} />
      <RejectModal row={rejecting} onClose={() => setRejecting(null)} />
    </div>
  );
}

function ApproveModal({ row, sites, onClose }: { row: RequestRow | null; sites: SiteItem[]; onClose: () => void }) {
  // Remount per row so the form starts from that request's suggestions.
  return row ? <ApproveForm key={row.id} row={row} sites={sites} onClose={onClose} /> : null;
}

function ApproveForm({ row, sites, onClose }: { row: RequestRow; sites: SiteItem[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [role, setRole] = useState<Role>(row.inviteRole ?? "viewer");
  const [siteIds, setSiteIds] = useState<number[]>(row.inviteSiteIds?.length ? row.inviteSiteIds : row.requestedSiteIds);
  const [notifyVia, setNotifyVia] = useState<NotifyVia>("Push + email");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const approve = useMutation({
    mutationFn: () => api(`/api/users/${row.id}/approve`, { body: { role, siteIds, notifyVia } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pending-requests"] });
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["status"] });
      toast({ tone: "success", title: `${row.name} approved`, body: "An approval email was sent." });
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setFields(e.fields);
        setError(e.message);
      } else setError("Could not approve the request.");
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Approve ${row.name}`}
      description={row.email}
      width={560}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => approve.mutate()} loading={approve.isPending} disabled={role !== "admin" && siteIds.length === 0}>
            Approve access
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {row.note && (
          <div className="rounded-[10px] border border-line bg-page px-3 py-2 text-[13px] text-ink-2">
            <span className="font-semibold text-ink">Their note: </span>
            {row.note}
          </div>
        )}
        <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
          <Select label="Role" value={role} onChange={(e) => setRole(e.target.value as Role)} error={fields.role}>
            <option value="viewer">Viewer</option>
            <option value="engineer">Maintenance Engineer</option>
            <option value="admin">Admin</option>
          </Select>
          <Select label="Notify via" value={notifyVia} onChange={(e) => setNotifyVia(e.target.value as NotifyVia)}>
            <option>Push + email</option>
            <option>Push</option>
            <option>Email</option>
          </Select>
        </div>
        {role === "admin" && (
          <InfoBox tone="warning" icon="alert">
            Admins can access every site, every user and all settings. Only approve Admin for people you know.
          </InfoBox>
        )}
        <fieldset>
          <legend className="mb-2 text-[13px] font-semibold text-ink-2">Site access</legend>
          {role === "admin" ? (
            <p className="text-[13px] text-muted">Admins can access all sites.</p>
          ) : (
            <div className="space-y-2">
              {sites
                .filter((s) => !s.archived)
                .map((s) => (
                  <Checkbox
                    key={s.id}
                    label={
                      <>
                        {s.name}
                        {row.requestedSiteIds.includes(s.id) && <span className="ml-1.5 text-xs text-info-ink">(requested)</span>}
                      </>
                    }
                    checked={siteIds.includes(s.id)}
                    onChange={(c) => setSiteIds(c ? [...siteIds, s.id] : siteIds.filter((x) => x !== s.id))}
                  />
                ))}
              {fields.siteIds && <p className="text-xs font-medium text-danger-dark">{fields.siteIds}</p>}
            </div>
          )}
        </fieldset>
        {error && !Object.keys(fields).length && (
          <InfoBox tone="danger" icon="alert">
            {error}
          </InfoBox>
        )}
      </div>
    </Modal>
  );
}

function RejectModal({ row, onClose }: { row: RequestRow | null; onClose: () => void }) {
  return row ? <RejectForm key={row.id} row={row} onClose={onClose} /> : null;
}

function RejectForm({ row, onClose }: { row: RequestRow; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const reject = useMutation({
    mutationFn: () => api(`/api/users/${row.id}/reject`, { body: { reason: reason.trim() || undefined } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["pending-requests"] });
      qc.invalidateQueries({ queryKey: ["status"] });
      toast({ tone: "success", title: `Request from ${row.name} rejected`, body: "A polite rejection email was sent." });
      onClose();
    },
    onError: (e) => toast({ tone: "error", title: "Could not reject", body: (e as Error).message }),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Reject request from ${row.name}?`}
      width={480}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => reject.mutate()} loading={reject.isPending}>
            Reject request
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-2">{row.email} will get a polite email and will not be able to sign in.</p>
        <Textarea label="Reason (optional, included in the email)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} rows={3} maxLength={300} hint={`${reason.length}/300`} />
      </div>
    </Modal>
  );
}

interface InviteRow {
  id: number;
  email: string | null;
  role: Role;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  usedBy: string | null;
}

function InvitesCard({ sites, mode }: { sites: SiteItem[]; mode: "off" | "request" | "invite" | undefined }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ["invites"], queryFn: () => api<{ items: InviteRow[] }>("/api/users/invites") });
  const [open, setOpen] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: number) => api(`/api/users/invites/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["invites"] });
      toast({ tone: "success", title: "Invite revoked" });
    },
  });
  const [now] = useState(() => Date.now());
  const state = (i: InviteRow) => (i.usedAt ? "Used" : i.revokedAt ? "Revoked" : Date.parse(i.expiresAt) <= now ? "Expired" : "Active");
  return (
    <Card
      title="Invite codes"
      subtitle={mode === "invite" ? "Self-registration is Invite only: sign-up needs a valid code. Each code works once." : "Used when Self-registration is set to Invite only (Settings > Security)."}
      bodyClassName="p-0"
      actions={
        <Button size="sm" icon="plus" onClick={() => setOpen(true)}>
          Create invite
        </Button>
      }
    >
      {!q.data ? (
        <TableSkeleton rows={2} cols={5} />
      ) : q.data.items.length === 0 ? (
        <p className="px-5 py-4 text-[13px] text-muted">No invites yet.</p>
      ) : (
        <Table
          rows={q.data.items}
          rowKey={(i) => i.id}
          dense
          columns={[
            { key: "for", header: "For", render: (i) => <span className="text-ink-2">{i.email ?? "Any email"}</span> },
            { key: "role", header: "Suggested role", render: (i) => <RoleChip role={i.role} /> },
            { key: "state", header: "Status", render: (i) => <Pill tone={state(i) === "Active" ? "success" : "offline"}>{state(i)}{i.usedBy ? `: ${i.usedBy}` : ""}</Pill> },
            { key: "exp", header: "Expires", render: (i) => <span className="whitespace-nowrap text-[13px] text-ink-2">{fmtDateTime(i.expiresAt)}</span> },
            {
              key: "act",
              header: <span className="sr-only">Actions</span>,
              align: "right",
              render: (i) =>
                state(i) === "Active" ? (
                  <button className="text-[13px] font-semibold text-danger-dark hover:underline" onClick={() => revoke.mutate(i.id)}>
                    Revoke
                  </button>
                ) : null,
            },
          ]}
        />
      )}
      {open && <CreateInviteModal sites={sites} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function CreateInviteModal({ sites, onClose }: { sites: SiteItem[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [v, setV] = useState({ email: "", role: "viewer" as Role, siteIds: [] as number[], expiresDays: 7 });
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const create = useMutation({
    mutationFn: () => api<{ code: string; expiresAt: string }>("/api/users/invites", { body: v }),
    onSuccess: (r) => {
      setCode(r);
      qc.invalidateQueries({ queryKey: ["invites"] });
    },
    onError: (e) => e instanceof ApiError && setFields(e.fields),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={code ? "Invite code created" : "Create invite code"}
      width={520}
      footer={
        code ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => create.mutate()} loading={create.isPending}>
              Create code
            </Button>
          </>
        )
      }
    >
      {code ? (
        <div className="space-y-4">
          <InfoBox tone="warning" icon="key">
            Copy this code now. It is shown only once; only a hash is stored.
          </InfoBox>
          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-page px-4 py-3">
            <span className="font-mono text-xl font-bold tracking-[0.15em] text-ink">{code.code}</span>
            <Button size="sm" variant="secondary" icon="copy" onClick={() => navigator.clipboard?.writeText(code.code)}>
              Copy
            </Button>
          </div>
          <p className="text-[13px] text-muted">Single use. Expires {fmtDateTime(code.expiresAt)}. The person still verifies their email and you still approve the request.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <Input label="Restrict to email (optional)" type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} error={fields.email} hint="Leave empty to allow any address" />
          <div className="grid grid-cols-2 gap-4">
            <Select label="Suggested role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role })} hint="Pre-filled when you approve">
              <option value="viewer">Viewer</option>
              <option value="engineer">Maintenance Engineer</option>
              <option value="admin">Admin</option>
            </Select>
            <Select label="Expires after" value={String(v.expiresDays)} onChange={(e) => setV({ ...v, expiresDays: Number(e.target.value) })}>
              {[1, 3, 7, 14, 30].map((d) => (
                <option key={d} value={d}>
                  {d} day{d > 1 ? "s" : ""}
                </option>
              ))}
            </Select>
          </div>
          {v.role !== "admin" && (
            <fieldset>
              <legend className="mb-2 text-[13px] font-semibold text-ink-2">Suggested sites</legend>
              <div className="grid grid-cols-2 gap-2">
                {sites
                  .filter((s) => !s.archived)
                  .map((s) => (
                    <Checkbox key={s.id} label={s.name} checked={v.siteIds.includes(s.id)} onChange={(c) => setV({ ...v, siteIds: c ? [...v.siteIds, s.id] : v.siteIds.filter((x) => x !== s.id) })} />
                  ))}
              </div>
            </fieldset>
          )}
        </div>
      )}
    </Modal>
  );
}
