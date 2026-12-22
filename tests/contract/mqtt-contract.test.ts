import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { alertSchema, parseTopic, telemetrySchema } from "@/lib/server/ingest";
import { DEFAULT_SETTINGS } from "@/lib/shared/settings-schema";

// MQTT contract guard. Three files describe the same payloads and are owned by two people:
//   docs/mqtt-contract.md   - the written contract (firmware side reads this)
//   lib/server/ingest.ts    - what the backend accepts (Zod schemas)
//   scripts/simulator.py    - what the stand-in for the ESP32-S3 nodes publishes
// A change to one without the others fails this test in CI, so the PR has to update all three.

const root = process.cwd();
const doc = readFileSync(path.join(root, "docs", "mqtt-contract.md"), "utf8").replace(/\r\n/g, "\n");
const sim = readFileSync(path.join(root, "scripts", "simulator.py"), "utf8").replace(/\r\n/g, "\n");

/** Text of a "## Heading" section up to the next "## ". */
function section(md: string, heading: string) {
  const start = md.indexOf(`## ${heading}\n`);
  expect(start, `section "${heading}" in docs/mqtt-contract.md`).toBeGreaterThanOrEqual(0);
  const rest = md.slice(start + heading.length + 4);
  const end = rest.indexOf("\n## ");
  return end === -1 ? rest : rest.slice(0, end);
}

const exampleJson = (s: string) => JSON.parse(/```json\n([\s\S]*?)```/.exec(s)![1]);
const tableFields = (s: string) => [...s.matchAll(/^\| `([a-z_]+)` \|/gm)].map((m) => m[1]).sort();
const requiredFields = (s: string) => [...s.matchAll(/^\| `([a-z_]+)` \|[^|]*\| yes \|/gm)].map((m) => m[1]).sort();

/** Keys of the dict returned by `def <fn>(...)` in simulator.py. */
function simulatorKeys(fn: string) {
  const body = new RegExp(`def ${fn}\\(self[^)]*\\)[^:]*:\\n\\s+return \\{([\\s\\S]*?)\\n\\s+\\}`).exec(sim);
  expect(body, `def ${fn}() in scripts/simulator.py`).not.toBeNull();
  return [...body![1].matchAll(/"([a-z_]+)":/g)].map((m) => m[1]).sort();
}

const shapeKeys = (s: { shape: Record<string, unknown> }) => Object.keys(s.shape).sort();
const requiredKeys = (s: { shape: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }) =>
  Object.entries(s.shape)
    .filter(([, f]) => !f.safeParse(undefined).success)
    .map(([k]) => k)
    .sort();

describe("MQTT contract: telemetry", () => {
  const s = section(doc, "Telemetry JSON");

  it("the documented example is accepted by the backend", () => {
    expect(telemetrySchema.safeParse(exampleJson(s)).success).toBe(true);
  });

  it("documented fields = backend schema fields = simulator fields", () => {
    expect(tableFields(s)).toEqual(shapeKeys(telemetrySchema));
    expect(simulatorKeys("telemetry")).toEqual(shapeKeys(telemetrySchema));
  });

  it("required fields match", () => {
    expect(requiredFields(s)).toEqual(requiredKeys(telemetrySchema));
  });

  it("rejects payloads that break the contract", () => {
    const ok = exampleJson(s);
    expect(telemetrySchema.safeParse({ ...ok, node_id: "N-7" }).success).toBe(false);
    expect(telemetrySchema.safeParse({ ...ok, seq: -1 }).success).toBe(false);
    expect(telemetrySchema.safeParse({ ...ok, rssi: 12 }).success).toBe(false);
    expect(telemetrySchema.safeParse({ ...ok, event_time: "not a time" }).success).toBe(false);
  });
});

describe("MQTT contract: alert", () => {
  const s = section(doc, "Alert JSON");

  it("the documented example is accepted by the backend", () => {
    expect(alertSchema.safeParse(exampleJson(s)).success).toBe(true);
  });

  it("documented fields = backend schema fields = simulator fields", () => {
    expect(tableFields(s)).toEqual(shapeKeys(alertSchema));
    expect(simulatorKeys("alert")).toEqual(shapeKeys(alertSchema));
  });

  it("required fields match", () => {
    expect(requiredFields(s)).toEqual(requiredKeys(alertSchema));
  });

  it("status is limited to normal / warning / anomaly", () => {
    const ok = exampleJson(s);
    for (const status of ["normal", "warning", "anomaly"]) expect(alertSchema.safeParse({ ...ok, status }).success).toBe(true);
    expect(alertSchema.safeParse({ ...ok, status: "critical" }).success).toBe(false);
  });
});

describe("MQTT contract: topics", () => {
  const prefix = DEFAULT_SETTINGS.broker.topicPrefix;

  it("documented topics parse with the default prefix", () => {
    const topics = [...section(doc, "Topics").matchAll(/^(\S+\/\{site\}\/\{node\}\/(telemetry|alert))/gm)].map((m) => m[1]);
    expect(topics).toHaveLength(2);
    for (const t of topics) {
      const real = t.replace("{site}", "wah-plant").replace("{node}", "AS-N-007");
      expect(parseTopic(real, prefix)).toMatchObject({ site: "wah-plant", node: "AS-N-007" });
    }
  });

  it("the simulator publishes to {prefix}/{site}/{node}/{kind} with the same default prefix", () => {
    expect(sim).toContain('return f"{self.prefix}/{n.site}/{n.id}/{kind}"');
    expect(sim).toContain(`p.add_argument("--prefix", default="${prefix}")`);
  });

  it("rejects foreign prefixes, unknown kinds and extra levels", () => {
    expect(parseTopic(`other/wah-plant/AS-N-007/telemetry`, prefix)).toBeNull();
    expect(parseTopic(`${prefix}/wah-plant/AS-N-007/config`, prefix)).toBeNull();
    expect(parseTopic(`${prefix}/wah-plant/AS-N-007/telemetry/x`, prefix)).toBeNull();
  });
});
