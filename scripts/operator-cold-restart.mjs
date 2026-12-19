// Run from the nyaninja repository root with Node 22.18+.
// Two processes share only SQLite and a temporary project file. The model
// adapter is deterministic. The Durable Object KV interface runs on local SQLite.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
if (process.argv.length === 2) {
  const temp = mkdtempSync(join(tmpdir(), "nyaninja-restart-"));
  try {
    for (const [attempt, expected] of [
      ["first", 42],
      ["second", 0],
    ]) {
      const result = spawnSync(process.execPath, [process.argv[1], attempt, temp], {
        stdio: "inherit",
        timeout: 30000,
      });
      assert.equal(result.status, expected);
    }
    console.log("PASS: resumed from SQLite, verified once, no duplicate write");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  process.exit(0);
}
const { createProjectNyaNinjaRuntime } = await import("../src/runner/runtime-factory.mjs");
const { createDurableObjectJournalStore } = await import("../src/core/durable-object-journal-store.mjs");
const { createDurableObjectAgentIdempotencyStore } = await import("../src/core/durable-object-agent-idempotency-store.mjs");
const { createDurableObjectAgentCheckpointStore } = await import("../src/core/durable-object-agent-checkpoint-store.mjs");
const { ToolRegistry } = await import("../src/core/tool-registry.mjs");
const dir = process.argv[3],
  attemptId = process.argv[2],
  file = dir + "/config.json";
assert.ok(["first", "second"].includes(attemptId));
assert.ok(dir?.startsWith(join(tmpdir(), "nyaninja-restart-")));
const db = new DatabaseSync(dir + "/state.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS rows(k TEXT PRIMARY KEY, v TEXT)");
const storage = {
  transactionSync(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  },
  kv: {
    put(k, v) {
      db.prepare("INSERT OR REPLACE INTO rows VALUES(?,?)").run(
        k,
        JSON.stringify(v),
      );
    },
    get(k) {
      const row = db.prepare("SELECT v FROM rows WHERE k=?").get(k);
      return row ? JSON.parse(row.v) : undefined;
    },
    delete(k) {
      db.prepare("DELETE FROM rows WHERE k=?").run(k);
    },
    list({ prefix, limit, startAfter = "" }) {
      return db
        .prepare(
          "SELECT k,v FROM rows WHERE k>? AND instr(k,?)=1 ORDER BY k LIMIT ?",
        )
        .all(startAfter, prefix, limit)
        .map((r) => [r.k, JSON.parse(r.v)]);
    },
  },
};
const j = createDurableObjectJournalStore({ storage }),
  id = createDurableObjectAgentIdempotencyStore({ storage }),
  cp = createDurableObjectAgentCheckpointStore({ storage });
const coordinator = {
  appendJournalEntry: ({ key, value }) => j.append(key, value),
  listJournalEntries: ({ prefix }) => j.list(prefix),
  getAgentIdempotency: ({ key }) => id.get(key),
  createAgentIdempotency: ({ key, value }) => id.create(key, value),
  updateAgentIdempotency: ({ key, value }) => id.update(key, value),
  getAgentCheckpoint: cp.get,
  saveAgentCheckpoint: cp.save,
  clearAgentCheckpoint: cp.clear,
};
const runId = "cold-start";
const rt = await createProjectNyaNinjaRuntime({
  runId,
  coordinator,
  projectId: "demo",
  missionId: "demo-mission",
  attemptId,
});
const config = () => JSON.parse(readFileSync(file, "utf8"));
if (!existsSync(file)) writeFileSync(file, '{"revision":1,"port":-1}');
const registry = new ToolRegistry()
  .register({
    name: "check_config",
    description: "Validate port",
    risk: "read",
    execute: async () => ({ exitCode: config().port === 8080 ? 0 : 1 }),
  })
  .register({
    name: "fix_config",
    description: "Update port",
    risk: "write",
    execute: async () => {
      assert.equal(config().revision, 1);
      writeFileSync(file, '{"revision":2,"port":8080}');
      return config();
    },
  });
const call = (name) => ({
  kind: "tool_calls",
  calls: [{ name, arguments: {} }],
});
const result = await rt.runAgent({
  goal: "Set the server port to 8080 and validate the config",
  registry,
  authorizeTool: async () => ({ allowed: true }),
  getWorkspaceRevision: async ({ tool }) =>
    tool === "fix_config" ? null : config().revision,
  answerPolicy: {
    validate: async () => ({ ok: config().port === 8080 }),
    strip: async () => "",
  },
  model: {
    complete: async ({ step, messages }) => {
      const prev = messages.filter((m) => m.role === "tool").at(-1);
      const output = prev && JSON.parse(prev.content).output;
      console.log({ attemptId, step, output });
      if (attemptId === "first" && step === 3) {
        assert.equal(config().revision, 2);
        process.exit(42);
      }
      if (attemptId === "second") assert.ok(step >= 3);
      if (!prev || output?.revision === 2) return call("check_config");
      if (output.exitCode === 1) return call("fix_config");
      assert.equal(output.exitCode, 0);
      return { kind: "final", text: "Configuration verified" };
    },
  },
});
assert.equal(result.status, "completed");
assert.equal(await cp.get({ runId }), null);
assert.equal(await rt.journal.verify(), true);
assert.equal(config().revision, 2);
assert.deepEqual(
  result.receipts.filter((r) => r.kind === "tool").map((r) => r.name),
  ["check_config", "fix_config", "check_config"],
);
assert.deepEqual(
  result.receipts
    .filter((r) => r.kind === "model")
    .map((r) => r.input.readiness.level),
  ["normal", "cautious", "cautious", "normal"],
);
console.log(
  result.receipts
    .filter((r) => r.kind === "model")
    .map((r) => [r.attemptId, r.input.step, r.input.readiness.level]),
  result.status,
  config(),
);
