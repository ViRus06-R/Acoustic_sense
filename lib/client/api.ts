"use client";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fields: Record<string, string> = {},
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const UNAUTHORIZED_EVENT = "as:unauthorized";

// Access tokens live 15 minutes. On a 401 the client refreshes once (single flight shared by every
// request and by the real-time stream), then retries. If the refresh fails, the user must sign in.
const NO_REFRESH = ["/api/auth/login", "/api/auth/refresh", "/api/auth/logout", "/api/auth/signup", "/api/auth/pending", "/api/auth/verify-email", "/api/auth/reset", "/api/auth/forgot", "/api/auth/token"];
let refreshing: Promise<boolean> | null = null;

export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch("/api/auth/refresh", { method: "POST", headers: { "x-requested-with": "acoustic-sense" }, credentials: "same-origin" })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal; form?: FormData } = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { "x-requested-with": "acoustic-sense" };
  let payload: BodyInit | undefined;
  if (opts.form) payload = opts.form;
  else if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path, { method: opts.method ?? (payload ? "POST" : "GET"), headers, body: payload, signal: opts.signal, credentials: "same-origin" });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "Cannot reach the server. Check your connection.");
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const noRefresh = NO_REFRESH.some((p) => path.startsWith(p));
    if (res.status === 401 && !noRefresh && !retried) {
      if (await refreshSession()) return api<T>(path, opts, true);
    }
    if (res.status === 401 && !noRefresh) window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    throw new ApiError(res.status, (data.error as string) ?? `Request failed (${res.status})`, (data.fields as Record<string, string>) ?? {}, data);
  }
  return data as T;
}

export function qs(params: Record<string, string | number | null | undefined | boolean>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "" && v !== false) sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}
