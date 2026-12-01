import { NextResponse, type NextRequest } from "next/server";
import { getSetting } from "@/lib/server/settings";

// API edge checks (runs before every /api route handler):
//  - CORS: only the app's own origin (and APP_URL, when the app sits behind a reverse proxy) may call
//    the API from a browser. Preflights from other origins are refused, so a foreign site can never
//    send the custom CSRF header.
//  - Body size: requests larger than the limit are refused before they are read.
// Authentication and authorization are enforced inside each handler (lib/server/http.ts `route`).

const JSON_LIMIT = 256 * 1024;
const UPLOAD_LIMIT = 2 * 1024 * 1024; // logo upload (the handler itself allows 1 MB)

function allowedOrigins(req: NextRequest) {
  const set = new Set<string>([req.nextUrl.origin]);
  if (process.env.APP_URL) {
    try {
      set.add(new URL(process.env.APP_URL).origin);
    } catch {}
  }
  return set;
}

export async function proxy(req: NextRequest) {
  // Self-registration Off: answer /signup with a real 404 status. (The page itself also calls notFound(),
  // but the auth layout streams first, so the status there would stay 200.)
  if (!req.nextUrl.pathname.startsWith("/api/")) {
    const mode = await getSetting("security")
      .then((s) => s.selfRegistration)
      .catch(() => "request");
    if (mode === "off") return NextResponse.rewrite(new URL("/_not-found", req.url), { status: 404 });
    return NextResponse.next();
  }
  const origin = req.headers.get("origin");
  const allowed = allowedOrigins(req);
  const originOk = !origin || allowed.has(origin);

  if (req.method === "OPTIONS") {
    if (!origin || !originOk) return new NextResponse(null, { status: 403 });
    return new NextResponse(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
        "Access-Control-Allow-Headers": "content-type, x-requested-with",
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      },
    });
  }
  if (!originOk && req.method !== "GET" && req.method !== "HEAD") {
    return NextResponse.json({ error: "Cross-origin request blocked" }, { status: 403 });
  }

  const limit = req.nextUrl.pathname === "/api/settings/logo" ? UPLOAD_LIMIT : JSON_LIMIT;
  if (Number(req.headers.get("content-length") ?? 0) > limit) {
    return NextResponse.json({ error: "Request body too large" }, { status: 413 });
  }

  const res = NextResponse.next();
  if (origin && originOk) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Access-Control-Allow-Credentials", "true");
    res.headers.set("Vary", "Origin");
  }
  return res;
}

export const config = {
  matcher: ["/api/:path*", "/signup", "/signup/:path*"],
};
