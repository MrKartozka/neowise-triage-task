import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify } from "./mock-ai.mjs";

export const ALLOWED_TOPICS = new Set(["delivery", "pricing", "other"]);
export const AI_TIMEOUT_MS = 300;
const MAX_BODY_BYTES = 64 * 1024;

const MANUAL_REVIEW_RESPONSE = Object.freeze({
  status: "manual_review",
  topic: null,
  draft: null,
});

const html = await readFile(new URL("./index.html", import.meta.url));
const css = await readFile(new URL("./styles.css", import.meta.url));
const clientJs = await readFile(new URL("./app.js", import.meta.url));

const STATIC_ASSETS = new Map([
  ["/", { type: "text/html; charset=utf-8", body: html }],
  ["/styles.css", { type: "text/css; charset=utf-8", body: css }],
  ["/app.js", { type: "application/javascript; charset=utf-8", body: clientJs }],
]);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

export function parseInputText(rawBody) {
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false };
  }
  if (typeof parsed.text !== "string" || parsed.text.trim().length === 0) {
    return { ok: false };
  }
  return { ok: true, text: parsed.text.trim() };
}

export function validateAiOutput(rawOutput) {
  if (typeof rawOutput !== "string") {
    return { ok: false };
  }
  let parsed;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false };
  }
  if (!ALLOWED_TOPICS.has(parsed.topic)) {
    return { ok: false };
  }
  if (typeof parsed.draft !== "string" || parsed.draft.trim().length === 0) {
    return { ok: false };
  }
  return {
    ok: true,
    topic: parsed.topic,
    draft: parsed.draft.trim(),
  };
}

async function classifyWithTimeout(text, classifyFn, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await classifyFn(text, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readRequestBody(request) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createApp({ classifyFn = classify, timeoutMs = AI_TIMEOUT_MS } = {}) {
  async function handleTriage(request, response) {
    let rawBody;
    try {
      rawBody = await readRequestBody(request);
    } catch (err) {
      if (err?.message === "PAYLOAD_TOO_LARGE") {
        return json(response, 400, { status: "invalid_input" });
      }
      throw err;
    }

    const input = parseInputText(rawBody);
    if (!input.ok) {
      return json(response, 400, { status: "invalid_input" });
    }

    let rawAiOutput;
    try {
      rawAiOutput = await classifyWithTimeout(input.text, classifyFn, timeoutMs);
    } catch {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    const validated = validateAiOutput(rawAiOutput);
    if (!validated.ok) {
      return json(response, 200, MANUAL_REVIEW_RESPONSE);
    }

    return json(response, 200, {
      status: "ready",
      topic: validated.topic,
      draft: validated.draft,
    });
  }

  return createServer(async (request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;

    if (request.method === "GET" && STATIC_ASSETS.has(pathname)) {
      const asset = STATIC_ASSETS.get(pathname);
      response.writeHead(200, { "Content-Type": asset.type });
      response.end(asset.body);
      return;
    }

    if (request.method !== "POST" || pathname !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }

    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const server = createApp();
  server.listen(port, "127.0.0.1", () => {
    console.log(`Server listening on http://127.0.0.1:${port}`);
  });
}
