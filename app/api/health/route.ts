import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { publicRoute } from "@/lib/server/http";
import { brokerState } from "@/lib/server/realtime";

// Liveness/readiness probe for Docker, Jenkins and monitoring. Public, read-only, no data about users,
// nodes or alerts. 200 when the database answers (the broker is reported but does not fail the probe,
// because the app keeps working and reconnects on its own); 503 when the database is down.
// Not cached: with cacheComponents on, route handlers that read the database are dynamic by default.

export const GET = publicRoute(async () => {
  let db: "up" | "down" = "down";
  try {
    db = (await q1<{ ok: number }>("SELECT 1 AS ok"))?.ok === 1 ? "up" : "down";
  } catch {
    db = "down";
  }
  const broker = brokerState().status;
  const status = db === "up" ? (broker === "connected" ? "ok" : "degraded") : "down";
  return NextResponse.json(
    { status, db, broker, uptimeSec: Math.round(process.uptime()), time: new Date().toISOString() },
    { status: db === "up" ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
});
