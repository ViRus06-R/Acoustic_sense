import { route } from "@/lib/server/http";
import { authenticate } from "@/lib/server/auth";
import { allowEvent, brokerState, bus, type RealtimeEvent } from "@/lib/server/realtime";

const REVALIDATE_MS = 30_000;

// Server-Sent Events. Authenticated at connect with the access token (route wrapper), re-validated every
// 30 s and closed when the access token expires (the client refreshes and reconnects), and closed at once
// on sign-out, disable or a role/site change. MQTT credentials never reach the browser: the backend
// subscribes to the broker and relays only the events allowed below.
export const GET = route({}, async (req, { user }) => {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const close = (event: "reauth" | "session-revoked", reason: string) => {
        send(event, { reason });
        cleanup();
        try {
          controller.close();
        } catch {}
      };
      send("hello", { broker: brokerState().status, accessExp: user.accessExp });
      const onEvent = (ev: RealtimeEvent) => {
        if (!allowEvent(ev, user)) return;
        if (ev.type === "session-revoked") {
          if (!ev.familyId || ev.familyId === user.sessionId) close("session-revoked", "signed_out");
          return;
        }
        if (ev.type === "user-changed") return close("reauth", "user_changed");
        send(ev.type, ev);
      };
      bus().on("event", onEvent);
      const ping = setInterval(() => send("ping", { t: Date.now(), broker: brokerState().status }), 15_000);
      const recheck = setInterval(async () => {
        if (Date.now() >= user.accessExp * 1000) return close("reauth", "token_expired");
        const r = await authenticate(req).catch(() => null);
        if (!r) return;
        if (!r.ok) return close(r.reason === "expired" ? "reauth" : "session-revoked", r.reason);
        if (r.user.role !== user.role || r.user.siteIds.join() !== user.siteIds.join()) close("reauth", "user_changed");
      }, REVALIDATE_MS);
      cleanup = () => {
        closed = true;
        clearInterval(ping);
        clearInterval(recheck);
        bus().off("event", onEvent);
      };
      req.signal.addEventListener("abort", () => {
        cleanup();
        try {
          controller.close();
        } catch {}
      });
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});
