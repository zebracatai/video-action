import { createHash, randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import {
  APIError,
  AuthenticationError,
  InsufficientFundsError,
  VideoFailedError,
  WaitTimeoutError,
  Zebracat,
} from "@zebracat/sdk";

const MAX_TEXT = 20000;
const KEYS_URL = "https://studio.zebracat.ai/developers";
const AUTH_DOCS = "https://api.zebracat.ai/docs/guides/errors#authentication_failed";
const INPUT_KINDS = ["idea", "script", "url"];
const ASPECTS = ["vertical", "horizontal", "square"];

class StepError extends Error {
  constructor(type, message) {
    super(message);
    this.type = type;
  }
}

/** Workflow-command text cannot carry raw newlines or %; this is the escaping @actions/core uses. */
function escape(text) {
  return String(text).split("%").join("%25").split("\r").join("%0D").split("\n").join("%0A");
}

export class Step {
  constructor(env) {
    this.env = env;
  }

  input(name) {
    return (this.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
  }

  output(name, value) {
    if (value === undefined || value === null) return;
    const file = this.env.GITHUB_OUTPUT;
    if (!file) {
      console.log(`${name}=${value}`);
      return;
    }
    const delimiter = `zebracat_${randomUUID()}`;
    appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
  }

  summary(lines) {
    if (this.env.GITHUB_STEP_SUMMARY) appendFileSync(this.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
  }

  warning(message) {
    console.log(`::warning::${escape(message)}`);
  }

  error(message) {
    console.log(`::error::${escape(message)}`);
  }
}

function number(step, name, { min, max }) {
  const raw = step.input(name);
  const value = Number(raw);
  if (raw === "" || !Number.isFinite(value) || value < min || (max !== undefined && value > max)) {
    const range = max === undefined ? `${min} or more` : `between ${min} and ${max}`;
    throw new StepError("invalid_input", `${name} must be a number ${range}; it is "${raw}".`);
  }
  return value;
}

function oneOf(step, name, allowed) {
  const value = step.input(name);
  if (!allowed.includes(value)) {
    throw new StepError("invalid_input", `${name} must be one of ${allowed.join(", ")}; it is "${value}".`);
  }
  return value;
}

/** The quote's price in cents, or null when it cannot be checked against a budget (no dollar price, or $0 for paid credits). */
export function knownCents(quote) {
  if (quote.usd === null || quote.usd === undefined) return null;
  const cents = Math.round(Number(quote.usd) * 100);
  if (!Number.isFinite(cents) || (cents === 0 && quote.credits > 0)) return null;
  return cents;
}

/** Same workflow run, job and text gives the same key, so a re-run within 24 hours reuses the plan instead of making a second one. */
function planKey(env, text) {
  if (!env.GITHUB_RUN_ID) return `video-action-${randomUUID()}`;
  const seed = [env.GITHUB_REPOSITORY, env.GITHUB_RUN_ID, env.GITHUB_JOB, text].join("\n");
  return `video-action-${createHash("sha256").update(seed).digest("hex").slice(0, 40)}`;
}

function readSettings(step) {
  const apiKey = step.input("api-key");
  if (!apiKey) {
    throw new StepError(
      "missing_key",
      `The api-key input is empty. Create a key at ${KEYS_URL}, save it as a repository secret named ZEBRACAT_API_KEY ` +
        "and pass api-key: ${{ secrets.ZEBRACAT_API_KEY }}. Workflows started from a fork's pull request get no secrets.",
    );
  }
  let text = step.input("text");
  if (!text) throw new StepError("invalid_input", "The text input is empty: give the release notes or idea to make the video from.");
  if (text.length > MAX_TEXT) {
    step.warning(`The text has ${text.length} characters; only the first ${MAX_TEXT} are sent.`);
    text = text.slice(0, MAX_TEXT);
  }
  const waitRaw = step.input("wait");
  if (waitRaw !== "true" && waitRaw !== "false") {
    throw new StepError("invalid_input", `wait must be true or false; it is "${waitRaw}".`);
  }
  return {
    apiKey,
    text,
    inputKind: oneOf(step, "input-kind", INPUT_KINDS),
    aspect: oneOf(step, "aspect", ASPECTS),
    maxUsd: number(step, "max-usd", { min: 0 }),
    seconds: number(step, "seconds", { min: 1, max: 600 }),
    timeoutMs: number(step, "timeout-minutes", { min: 1, max: 360 }) * 60_000,
    language: step.input("language"),
    mediaType: step.input("media-type"),
    wait: waitRaw === "true",
    baseURL: step.input("base-url") || undefined,
  };
}

function createRequest(settings) {
  const options = { seconds: settings.seconds, aspect: settings.aspect };
  if (settings.language) options.language = settings.language;
  if (settings.mediaType) options.media_type = settings.mediaType;
  return { brief: settings.text, input_kind: settings.inputKind, options, auto_generate: false };
}

function finishWithVideo(step, video) {
  step.output("status", "generated");
  step.output("video-url", video.video_url);
  step.output("editor-url", video.editor_url);
  console.log(`Video ready: ${video.video_url}`);
  step.summary([`### Zebracat video ready`, ``, `[Watch the video](${video.video_url})`]);
  return 0;
}

async function make(step, settings) {
  const client = new Zebracat({ apiKey: settings.apiKey, baseURL: settings.baseURL });

  const started = await client.createVideo(createRequest(settings), { idempotencyKey: planKey(step.env, settings.text) });
  const taskId = started.task_id;
  step.output("task-id", taskId);
  console.log(`Planning video ${taskId} (planning is free)`);

  let video = await client.waitForVideo(taskId, { timeoutMs: settings.timeoutMs });
  step.output("editor-url", video.editor_url);
  if (video.phase === "needs_input") {
    step.output("status", "needs-input");
    step.warning(`The plan has a question: ${video.question?.question ?? "open the editor"}. Answer it in the editor: ${video.editor_url}`);
    return 0;
  }
  if (video.phase === "completed") return finishWithVideo(step, video);

  const { rev } = await client.getVideoPlan(taskId);
  const quote = await client.quoteVideo(taskId);
  step.output("price-usd", quote.usd);
  step.output("credits", quote.credits);
  const price = quote.usd === null || quote.usd === undefined ? "no dollar price" : `$${quote.usd}`;
  console.log(`Price: ${price} (${quote.credits} credits). ${quote.why ?? ""}`.trim());
  step.summary([
    `### Zebracat video plan`,
    ``,
    `| Price | Credits | Plan |`,
    `|---|---|---|`,
    `| ${price} | ${quote.credits} | [Open in the editor](${video.editor_url}) |`,
  ]);

  if (settings.maxUsd === 0) {
    step.output("status", "quoted");
    console.log("max-usd is 0: nothing was spent. Set max-usd to make the video.");
    return 0;
  }
  const cents = knownCents(quote);
  let stop;
  if (cents === null) stop = "the dollar price is unknown, so it cannot be checked against max-usd";
  else if (!quote.sufficient) stop = `your API balance does not cover it; top up at ${KEYS_URL}`;
  else if (cents > Math.round(settings.maxUsd * 100)) stop = `${price} is over max-usd ($${settings.maxUsd})`;
  if (stop) {
    step.output("status", "not-generated");
    step.warning(`Not generated: ${stop}. The plan stays in your Zebracat account: ${video.editor_url}`);
    return 0;
  }

  // rev films exactly the plan priced above (409 if it changed since); the key makes a retry of this call safe.
  await client.generateVideo(taskId, { rev }, { idempotencyKey: `generate-${taskId}-${rev}` });
  console.log(`Generating for ${price}`);
  if (!settings.wait) {
    step.output("status", "generating");
    return 0;
  }
  video = await client.waitForVideo(taskId, { timeoutMs: settings.timeoutMs });
  return finishWithVideo(step, video);
}

function describe(err) {
  if (err instanceof StepError) return [err.type, err.message];
  if (err instanceof AuthenticationError) {
    return [
      "authentication",
      `Zebracat rejected the API key (401 authentication_failed). Check the ZEBRACAT_API_KEY secret, or create a key at ${KEYS_URL}. ${AUTH_DOCS}`,
    ];
  }
  if (err instanceof InsufficientFundsError) {
    return ["insufficient_funds", `Not enough API balance: ${err.message}. Top up at ${err.topupUrl ?? KEYS_URL}`];
  }
  if (err instanceof WaitTimeoutError) {
    return ["timeout", `The video was not ready within timeout-minutes; it keeps going in your Zebracat account. ${err.message}`];
  }
  if (err instanceof VideoFailedError) return ["video_failed", `The video stopped: ${err.message}`];
  if (err instanceof APIError) return [err.type ?? "api_error", `Zebracat API error: ${err.message}`];
  return ["error", err instanceof Error ? err.message : String(err)];
}

/** Runs the action with the environment GitHub gives a step; answers the process exit code. */
export async function run(env = process.env) {
  const step = new Step(env);
  try {
    const settings = readSettings(step);
    console.log(`::add-mask::${settings.apiKey}`);
    return await make(step, settings);
  } catch (err) {
    const [type, message] = describe(err);
    step.output("error-type", type);
    step.error(message);
    return 1;
  }
}
