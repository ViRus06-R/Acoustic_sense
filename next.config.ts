import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// No nonces: this app uses Partial Prerendering (cacheComponents), which nonce-based CSP does not support,
// so inline scripts are allowed while everything is restricted to this origin. 'unsafe-eval' is dev-only
// (React uses it for debugging); 'unsafe-inline' styles are needed by the chart library.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // HSTS only in production (it would pin localhost to HTTPS during development).
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Never cache API responses (they are per-user).
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
  /* config options here */
  experimental: {
    agentFeedback: true,
    // The dashboard is authenticated and loads user-scoped data in the browser, so only segments
    // that explicitly export `instant` are validated for instant navigation.
    instantInsights: {
      validationLevel: "manual-warning",
    },
  },
  // Native/Node-only server packages are loaded at runtime instead of bundled.
  serverExternalPackages: ["pg", "mqtt", "bcryptjs", "nodemailer"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
