// Runs the bundled action (dist/index.mjs, the file GitHub runs) the way a workflow step does: inputs as INPUT_*
// variables, outputs read back from the GITHUB_OUTPUT file. Every call goes to a local stand-in API; nothing is spent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { startStub } from "./stub-api.mjs";

const ACTION = new URL("../dist/index.mjs", import.meta.url).pathname;
const DEFAULTS = {
  "api-key": "sk-test-key",
  text: "v2.4.0: dark mode, faster search, and a fix for CSV exports.",
  "input-kind": "idea",
  "max-usd": "0",
  seconds: "30",
  aspect: "vertical",
  language: "",
  "media-type": "",
  wait: "true",
  "timeout-minutes": "1",
};
const stubs = [];
after(() => Promise.all(stubs.map((s) => s.close())));

/** Parses the name<<delimiter blocks a step writes to GITHUB_OUTPUT. */
function parseOutputs(text) {
  const outputs = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const [name, delimiter] = lines[i].split("<<");
    if (!delimiter) continue;
    const value = [];
    for (i += 1; lines[i] !== delimiter; i++) value.push(lines[i]);
    outputs[name] = value.join("\n");
  }
  return outputs;
}

async function runAction(stub, inputs = {}, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "video-action-"));
  const outputFile = join(dir, "output");
  const summaryFile = join(dir, "summary");
  writeFileSync(outputFile, "");
  writeFileSync(summaryFile, "");
  const env = { PATH: process.env.PATH, GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile, ...extraEnv };
  for (const [name, value] of Object.entries({ ...DEFAULTS, "base-url": stub?.url ?? "", ...inputs })) {
    env[`INPUT_${name.toUpperCase()}`] = value;
  }
  const child = spawn(process.execPath, [ACTION], { env });
  let stdout = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stdout += chunk));
  const code = await new Promise((resolve) => child.on("close", resolve));
  return {
    code,
    stdout,
    outputs: parseOutputs(readFileSync(outputFile, "utf8")),
    summary: readFileSync(summaryFile, "utf8"),
  };
}

async function stub(options) {
  const s = await startStub(options);
  stubs.push(s);
  return s;
}

test("a wrong key fails the step with the documented authentication error", async () => {
  const api = await stub();
  const result = await runAction(api, { "api-key": "not-a-real-key" });
  assert.equal(result.code, 1);
  assert.equal(result.outputs["error-type"], "authentication");
  assert.match(result.stdout, /::error::Zebracat rejected the API key \(401 authentication_failed\)/);
  assert.equal(api.generates().length, 0);
});

test("an empty key fails before any request", async () => {
  const api = await stub();
  const result = await runAction(api, { "api-key": "" });
  assert.equal(result.code, 1);
  assert.equal(result.outputs["error-type"], "missing_key");
  assert.equal(api.calls.length, 0);
});

test("max-usd 0 plans and prices the video and spends nothing", async () => {
  const api = await stub();
  const result = await runAction(api);
  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.outputs.status, "quoted");
  assert.equal(result.outputs["price-usd"], "1.50");
  assert.equal(result.outputs.credits, "150");
  assert.match(result.outputs["editor-url"], /^https:\/\/studio\.zebracat\.ai\//);
  assert.equal(api.generates().length, 0);
  const create = api.calls.find((c) => c.method === "POST" && c.path.endsWith("/videos"));
  assert.deepEqual(create.body, {
    brief: DEFAULTS.text,
    input_kind: "idea",
    options: { seconds: 30, aspect: "vertical" },
    auto_generate: false,
  });
  assert.match(result.summary, /\$1\.50/);
});

test("a price within max-usd generates once and outputs the video URL", async () => {
  const api = await stub();
  const result = await runAction(api, { "max-usd": "2", language: "spanish" });
  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.outputs.status, "generated");
  assert.match(result.outputs["video-url"], /\/files\/video\.mp4$/);
  const generates = api.generates();
  assert.equal(generates.length, 1);
  assert.deepEqual(generates[0].body, { rev: 1 });
  assert.equal(generates[0].idempotencyKey, `generate-${result.outputs["task-id"]}-1`);
  assert.equal(api.calls.find((c) => c.path.endsWith("/videos")).body.options.language, "spanish");
});

test("wait false starts the render and finishes the step", async () => {
  const api = await stub();
  const result = await runAction(api, { "max-usd": "2", wait: "false" });
  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.outputs.status, "generating");
  assert.equal(api.generates().length, 1);
});

test("a price over max-usd is not generated", async () => {
  const api = await stub({ usd: "3.00" });
  const result = await runAction(api, { "max-usd": "2" });
  assert.equal(result.code, 0);
  assert.equal(result.outputs.status, "not-generated");
  assert.match(result.stdout, /::warning::Not generated: \$3\.00 is over max-usd/);
  assert.equal(api.generates().length, 0);
});

test("an unknown dollar price is not generated", async () => {
  const api = await stub({ usd: null });
  const result = await runAction(api, { "max-usd": "100" });
  assert.equal(result.outputs.status, "not-generated");
  assert.equal(api.generates().length, 0);
});

test("a balance too low for the price is not generated", async () => {
  const api = await stub({ balance: 1 });
  const result = await runAction(api, { "max-usd": "5" });
  assert.equal(result.outputs.status, "not-generated");
  assert.match(result.stdout, /balance does not cover it/);
  assert.equal(api.generates().length, 0);
});

test("a plan that asks a question stops with needs-input", async () => {
  const api = await stub({ question: true });
  const result = await runAction(api, { "max-usd": "5" });
  assert.equal(result.code, 0);
  assert.equal(result.outputs.status, "needs-input");
  assert.match(result.stdout, /Which product should the video show\?/);
  assert.equal(api.generates().length, 0);
});

test("bad inputs fail with invalid_input before any request", async () => {
  const api = await stub();
  for (const inputs of [{ "max-usd": "-1" }, { seconds: "0" }, { aspect: "portrait" }, { "input-kind": "blog" }, { wait: "yes" }, { text: " " }]) {
    const result = await runAction(api, inputs);
    assert.equal(result.code, 1, JSON.stringify(inputs));
    assert.equal(result.outputs["error-type"], "invalid_input", JSON.stringify(inputs));
  }
  assert.equal(api.calls.length, 0);
});

test("text over 20,000 characters is cut with a warning", async () => {
  const api = await stub();
  const result = await runAction(api, { text: "a".repeat(20500) });
  assert.equal(result.code, 0, result.stdout);
  assert.match(result.stdout, /::warning::The text has 20500 characters/);
  assert.equal(api.calls.find((c) => c.path.endsWith("/videos")).body.brief.length, 20000);
});

test("a re-run of the same workflow run reuses the plan", async () => {
  const api = await stub();
  const run = { GITHUB_RUN_ID: "42", GITHUB_REPOSITORY: "acme/app", GITHUB_JOB: "video" };
  const first = await runAction(api, {}, run);
  const second = await runAction(api, {}, run);
  const other = await runAction(api, {}, { ...run, GITHUB_RUN_ID: "43" });
  assert.equal(first.outputs["task-id"], second.outputs["task-id"]);
  assert.notEqual(first.outputs["task-id"], other.outputs["task-id"]);
});
