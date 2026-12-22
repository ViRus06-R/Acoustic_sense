// One-time stack configuration after `npm run seed`, run INSIDE the app container:
//   docker compose exec -T app node scripts/ci/configure-stack.mjs
//   docker compose restart app            (the app reads the broker host at start-up)
// 1. Points the backend at the Mosquitto container (the default broker host is 127.0.0.1).
// 2. Gives Grafana's read-only role SELECT on the monitoring tables only.
// Idempotent. Uses DATABASE_URL from the container environment; prints no secrets.
import pg from "pg";

const MONITORING_TABLES = ["sites", "lines", "machines", "telemetry", "alerts", "sync_history"];
// nodes: column grant, so the MQTT password hashes stay unreadable.
const NODE_COLUMNS = ["id", "site_id", "machine_id", "firmware", "model", "threshold", "rssi", "pending", "inference_ms", "last_heartbeat_at", "decommissioned_at"];
const brokerHost = process.env.MQTT_HOST || "mosquitto";

if (!process.env.DATABASE_URL) {
  console.error("[configure] DATABASE_URL is not set (run this inside the app container).");
  process.exit(2);
}
const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
try {
  await c.query(
    `INSERT INTO settings(key, value) VALUES ('broker', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value`,
    [JSON.stringify({ host: brokerHost, port: 1883 })],
  );
  console.log(`[configure] broker host = ${brokerHost}:1883`);
  const role = await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'grafana_ro'");
  if (role.rowCount) {
    await c.query(`GRANT SELECT ON ${MONITORING_TABLES.map((t) => `public.${t}`).join(", ")} TO grafana_ro`);
    await c.query(`GRANT SELECT (${NODE_COLUMNS.join(", ")}) ON public.nodes TO grafana_ro`);
    console.log(`[configure] grafana_ro may read: ${MONITORING_TABLES.join(", ")}, nodes(${NODE_COLUMNS.length} columns)`);
  } else {
    console.warn("[configure] role grafana_ro not found (volume created before db/init existed?); Grafana panels will be empty");
  }
} finally {
  await c.end();
}
