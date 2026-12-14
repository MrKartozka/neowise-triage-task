import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createApp, parseInputText, validateAiOutput } from "../server.mjs";

async function withServer(run, options = {}) {
  const server = createApp(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function postTriage(baseUrl, rawBody) {
  const res = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe("parseInputText unit tests", () => {
  test("Should trim and accept non-empty text string", () => {
    const raw = JSON.stringify({ text: "  Сколько стоит доставка?  " });

    const result = parseInputText(raw);

    assert.deepEqual(result, { ok: true, text: "Сколько стоит доставка?" });
  });

  test("Should reject empty or whitespace-only text", () => {
    assert.deepEqual(parseInputText(JSON.stringify({ text: "" })), { ok: false });
    assert.deepEqual(parseInputText(JSON.stringify({ text: "   \n\t " })), { ok: false });
  });

  test("Should reject missing, non-string text, arrays, and broken JSON", () => {
    assert.deepEqual(parseInputText("{broken"), { ok: false });
    assert.deepEqual(parseInputText(JSON.stringify({})), { ok: false });
    assert.deepEqual(parseInputText(JSON.stringify({ text: 42 })), { ok: false });
    assert.deepEqual(parseInputText(JSON.stringify(["text"])), { ok: false });
  });
});

describe("validateAiOutput unit tests", () => {
  test("Should accept allowed topic and trimmed non-empty draft", () => {
    const raw = JSON.stringify({ topic: "pricing", draft: "  Уточним стоимость.  " });

    const result = validateAiOutput(raw);

    assert.deepEqual(result, {
      ok: true,
      topic: "pricing",
      draft: "Уточним стоимость.",
    });
  });

  test("Should reject unknown topic", () => {
    const raw = JSON.stringify({ topic: "refund", draft: "Текст" });

    const result = validateAiOutput(raw);

    assert.deepEqual(result, { ok: false });
  });

  test("Should reject blank draft and non-JSON output", () => {
    assert.deepEqual(validateAiOutput(JSON.stringify({ topic: "other", draft: "   " })), { ok: false });
    assert.deepEqual(validateAiOutput("not json"), { ok: false });
  });
});

describe("HTTP API happy path", () => {
  test("Should serve HTML, CSS, and JS assets on GET", async () => {
    await withServer(async (baseUrl) => {
      const htmlRes = await fetch(`${baseUrl}/`);
      const cssRes = await fetch(`${baseUrl}/styles.css`);
      const jsRes = await fetch(`${baseUrl}/app.js`);

      assert.equal(htmlRes.status, 200);
      assert.match(htmlRes.headers.get("content-type") || "", /text\/html/);
      assert.match(await htmlRes.text(), /Входящие заявки/);
      assert.equal(cssRes.status, 200);
      assert.match(cssRes.headers.get("content-type") || "", /text\/css/);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get("content-type") || "", /application\/javascript/);
    });
  });

  test("Should classify pricing request and return ready draft", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "Подскажите стоимость подключения" }));

      assert.equal(status, 200);
      assert.equal(data.status, "ready");
      assert.equal(data.topic, "pricing");
      assert.ok(data.draft.length > 0);
    });
  });

  test("Should classify delivery request and return ready draft", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "Когда будет доставка заказа?" }));

      assert.equal(status, 200);
      assert.equal(data.status, "ready");
      assert.equal(data.topic, "delivery");
    });
  });

  test("Should classify general request as other", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "Вопрос по договору" }));

      assert.equal(status, 200);
      assert.equal(data.status, "ready");
      assert.equal(data.topic, "other");
    });
  });
});

describe("HTTP API invalid input handling (400)", () => {
  test("Should return 400 invalid_input on empty text", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "   " }));

      assert.equal(status, 400);
      assert.deepEqual(data, { status: "invalid_input" });
    });
  });

  test("Should return 400 invalid_input on non-string text or malformed JSON", async () => {
    await withServer(async (baseUrl) => {
      const badJson = await postTriage(baseUrl, "{broken");
      const nonString = await postTriage(baseUrl, JSON.stringify({ text: 12345 }));

      assert.equal(badJson.status, 400);
      assert.deepEqual(badJson.data, { status: "invalid_input" });
      assert.equal(nonString.status, 400);
      assert.deepEqual(nonString.data, { status: "invalid_input" });
    });
  });
});

describe("HTTP API AI failure and 300ms timeout handling (manual_review)", () => {
  test("Should return manual_review on provider error ([error])", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "[error] сбой модели" }));

      assert.equal(status, 200);
      assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
    });
  });

  test("Should return manual_review on invalid JSON from AI ([bad-json])", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "[bad-json] мусор" }));

      assert.equal(status, 200);
      assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
    });
  });

  test("Should return manual_review on unsupported topic ([bad-topic])", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "[bad-topic] возврат" }));

      assert.equal(status, 200);
      assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
    });
  });

  test("Should return manual_review on blank draft ([empty-draft])", async () => {
    await withServer(async (baseUrl) => {
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "[empty-draft] пробелы" }));

      assert.equal(status, 200);
      assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
    });
  });

  test("Should abort AI call after 300ms on [timeout] and return manual_review", async () => {
    await withServer(async (baseUrl) => {
      const started = Date.now();
      const { status, data } = await postTriage(baseUrl, JSON.stringify({ text: "[timeout] долгий ответ" }));
      const elapsedMs = Date.now() - started;

      assert.equal(status, 200);
      assert.deepEqual(data, { status: "manual_review", topic: null, draft: null });
      assert.ok(elapsedMs < 800, `Expected timeout around 300ms, got ${elapsedMs}ms`);
    });
  });
});
