import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";

async function withServer(run) {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function postRaw(baseUrl, rawBody) {
  const res = await fetch(`${baseUrl}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawBody,
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe("Triage server happy path", () => {
  test("Should serve HTML page on GET /", async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") || "", /text\/html/);
      const body = await res.text();
      assert.match(body, /Входящие заявки/);
    });
  });

  test("Should return 200 ready with valid topic and draft", async () => {
    await withServer(async (baseUrl) => {
      const pricing = await postRaw(baseUrl, JSON.stringify({ text: "Подскажите стоимость подключения" }));
      assert.equal(pricing.status, 200);
      assert.equal(pricing.data.status, "ready");
      assert.equal(pricing.data.topic, "pricing");
      assert.ok(typeof pricing.data.draft === "string" && pricing.data.draft.length > 0);

      const delivery = await postRaw(baseUrl, JSON.stringify({ text: "Когда будет доставка заказа?" }));
      assert.equal(delivery.status, 200);
      assert.equal(delivery.data.status, "ready");
      assert.equal(delivery.data.topic, "delivery");

      const other = await postRaw(baseUrl, JSON.stringify({ text: "Здравствуйте, есть вопрос по договору" }));
      assert.equal(other.status, 200);
      assert.equal(other.data.status, "ready");
      assert.equal(other.data.topic, "other");
    });
  });
});

describe("Triage API invalid input cases", () => {
  test("Should return 400 invalid_input on empty, missing, non-string, or broken JSON", async () => {
    await withServer(async (baseUrl) => {
      const invalidPayloads = [
        "",
        "{broken-json",
        JSON.stringify(null),
        JSON.stringify(["text"]),
        JSON.stringify({}),
        JSON.stringify({ text: "" }),
        JSON.stringify({ text: "   \n\t  " }),
        JSON.stringify({ text: 12345 }),
        JSON.stringify({ text: null }),
        JSON.stringify({ text: { nested: true } }),
      ];

      for (const payload of invalidPayloads) {
        const { status, data } = await postRaw(baseUrl, payload);
        assert.equal(status, 400, `Expected 400 for payload: ${payload}`);
        assert.deepEqual(data, { status: "invalid_input" });
      }
    });
  });
});

describe("Triage API AI failure and timeout cases", () => {
  test("Should return 200 manual_review on AI error, bad JSON, bad topic, and empty draft", async () => {
    await withServer(async (baseUrl) => {
      const failureCases = [
        "[error] проверьте сбой провайдера",
        "[bad-json] невалидный ответ модели",
        "[bad-topic] неизвестная тема",
        "[empty-draft] пустой черновик из пробелов",
      ];

      for (const text of failureCases) {
        const { status, data } = await postRaw(baseUrl, JSON.stringify({ text }));
        assert.equal(status, 200, `Expected 200 for case: ${text}`);
        assert.deepEqual(data, {
          status: "manual_review",
          topic: null,
          draft: null,
        });
      }
    });
  });

  test("Should abort model after 300ms timeout and return manual_review", async () => {
    await withServer(async (baseUrl) => {
      const started = Date.now();
      const { status, data } = await postRaw(baseUrl, JSON.stringify({ text: "[timeout] долгий ответ модели" }));
      const elapsedMs = Date.now() - started;

      assert.equal(status, 200);
      assert.deepEqual(data, {
        status: "manual_review",
        topic: null,
        draft: null,
      });
      assert.ok(elapsedMs < 800, `Expected timeout around 300ms, got ${elapsedMs}ms`);
    });
  });
});
