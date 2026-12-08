import { strict as assert } from "node:assert";
import { test } from "node:test";
// @ts-expect-error TS5097: the plugin build never imports this test file.
import { setResubmitFlag } from "./resubmit.ts";
import {
  buildWebhookRequest,
  checkWebhookUrl,
  NOTICE_WEBHOOK_SENT,
  sendResubmitWebhook,
  videoIdFor,
  webhookEnabled,
  webhookFailedNotice,
  type WebhookDeps,
  type WebhookRequest,
  // @ts-expect-error TS5097: the plugin build never imports this test file.
} from "./webhook.ts";

const URL_OK = "https://example.invalid/hook";
const KEY = "fake-test-key";
const ON = { url: URL_OK, key: KEY };

interface Recorder {
  deps: WebhookDeps;
  requests: WebhookRequest[];
  notices: string[];
  logs: string[];
}

function recorder(respond: () => Promise<{ status: number }>): Recorder {
  const requests: WebhookRequest[] = [];
  const notices: string[] = [];
  const logs: string[] = [];
  return {
    requests,
    notices,
    logs,
    deps: {
      request: (req) => {
        requests.push(req);
        return respond();
      },
      notify: (m) => notices.push(m),
      log: (m) => logs.push(m),
    },
  };
}

const ok200 = () => Promise.resolve({ status: 200 });

// --- Settings: empty means off ------------------------------------------------

test("webhook: no call when the URL is empty (key set)", async () => {
  const r = recorder(ok200);
  await sendResubmitWebhook(r.deps, { url: "", key: KEY }, "4z2i6UsQG1k");
  await sendResubmitWebhook(r.deps, { url: "   ", key: KEY }, "4z2i6UsQG1k");
  assert.equal(r.requests.length, 0);
  assert.deepEqual(r.notices, []);
});

test("webhook: no call when the key is empty (URL set)", async () => {
  const r = recorder(ok200);
  await sendResubmitWebhook(r.deps, { url: URL_OK, key: "" }, "4z2i6UsQG1k");
  await sendResubmitWebhook(r.deps, { url: URL_OK, key: "  " }, "4z2i6UsQG1k");
  assert.equal(r.requests.length, 0);
  assert.deepEqual(r.notices, []);
});

test("webhook: enabled only when both are set and the URL is https", () => {
  assert.equal(webhookEnabled(ON), true);
  assert.equal(webhookEnabled({ url: "", key: "" }), false);
  assert.equal(webhookEnabled({ url: "http://example.invalid/hook", key: KEY }), false);
});

// --- https enforcement ---------------------------------------------------------

test("webhook: https enforcement", () => {
  assert.equal(checkWebhookUrl(""), "empty");
  assert.equal(checkWebhookUrl("   "), "empty");
  assert.equal(checkWebhookUrl(URL_OK), "ok");
  assert.equal(checkWebhookUrl("HTTPS://example.invalid/hook"), "ok");
  for (const bad of ["http://example.invalid/hook", "ftp://example.invalid/hook", "example.invalid/hook", "https://", "javascript:alert(1)", "file:///tmp/x"]) {
    assert.equal(checkWebhookUrl(bad), "not-https", bad);
  }
});

test("webhook: a non-https URL stored in settings never sends", async () => {
  const r = recorder(ok200);
  await sendResubmitWebhook(r.deps, { url: "http://example.invalid/hook", key: KEY }, "4z2i6UsQG1k");
  assert.equal(r.requests.length, 0);
});

// --- Request shape -------------------------------------------------------------

test("webhook: payload and header shape is exact", async () => {
  const r = recorder(ok200);
  await sendResubmitWebhook(r.deps, ON, "4z2i6UsQG1k");
  assert.equal(r.requests.length, 1);
  assert.deepEqual(r.requests[0], {
    url: URL_OK,
    method: "POST",
    contentType: "application/json",
    headers: { Authorization: "Bearer fake-test-key" },
    body: '{"source":"obsidian-signals","flagged":["4z2i6UsQG1k"]}',
    throw: false,
  });
  assert.deepEqual(buildWebhookRequest(ON, "abc").headers, { Authorization: "Bearer fake-test-key" });
});

test("webhook: videoId from frontmatter id, falling back to the file name", () => {
  assert.equal(videoIdFor({ id: "4z2i6UsQG1k" }, "other-name.md"), "4z2i6UsQG1k");
  assert.equal(videoIdFor({}, "7c8dMffFADA.md"), "7c8dMffFADA");
  assert.equal(videoIdFor(null, "7c8dMffFADA.MD"), "7c8dMffFADA");
  assert.equal(videoIdFor({ id: "" }, "APxY9VqpQyM.md"), "APxY9VqpQyM");
});

// --- Responses -----------------------------------------------------------------

test("webhook: 2xx shows 'Signals: resubmit sent'", async () => {
  for (const status of [200, 201, 204]) {
    const r = recorder(() => Promise.resolve({ status }));
    await sendResubmitWebhook(r.deps, ON, "4z2i6UsQG1k");
    assert.deepEqual(r.notices, ["Signals: resubmit sent"], String(status));
  }
  assert.equal(NOTICE_WEBHOOK_SENT, "Signals: resubmit sent");
});

test("webhook: non-2xx shows the failure notice; the flag stays set", async () => {
  for (const status of [400, 401, 404, 500]) {
    const r = recorder(() => Promise.resolve({ status }));
    const before = setResubmitFlag("---\nid: 4z2i6UsQG1k\n---\n");
    await sendResubmitWebhook(r.deps, ON, "4z2i6UsQG1k");
    assert.deepEqual(r.notices, [`Signals: webhook failed (${status}), the flag is still set; the watcher will pick it up`]);
    assert.ok(before.text.includes("signals_resubmit: true"));
  }
  assert.equal(webhookFailedNotice("500"), "Signals: webhook failed (500), the flag is still set; the watcher will pick it up");
});

test("webhook: a thrown error (async or sync) shows the failure notice; the flag stays set", async () => {
  const asyncThrow = recorder(() => Promise.reject(new Error("network down")));
  await sendResubmitWebhook(asyncThrow.deps, ON, "4z2i6UsQG1k");
  assert.deepEqual(asyncThrow.notices, ["Signals: webhook failed (error), the flag is still set; the watcher will pick it up"]);

  const syncThrow = recorder(() => {
    throw new Error("boom");
  });
  await sendResubmitWebhook(syncThrow.deps, ON, "4z2i6UsQG1k");
  assert.deepEqual(syncThrow.notices, ["Signals: webhook failed (error), the flag is still set; the watcher will pick it up"]);

  const flagged = setResubmitFlag("---\nid: 4z2i6UsQG1k\n---\n").text;
  assert.ok(flagged.includes("signals_resubmit: true"));
});

// --- Fire-and-forget and logging ----------------------------------------------

test("webhook: the flag write completes before the network resolves (fire-and-forget)", async () => {
  let resolveNetwork: (v: { status: number }) => void = () => {};
  const r = recorder(() => new Promise<{ status: number }>((resolve) => (resolveNetwork = resolve)));
  // The flag path: write first, then start the webhook without awaiting it.
  const written = setResubmitFlag("---\nid: 4z2i6UsQG1k\n---\n");
  const pending = sendResubmitWebhook(r.deps, ON, "4z2i6UsQG1k");
  assert.equal(written.edit, "added");
  assert.ok(written.text.includes("signals_resubmit: true"));
  assert.equal(r.requests.length, 1, "request started");
  assert.deepEqual(r.notices, [], "no webhook notice before the network resolves");
  resolveNetwork({ status: 200 });
  await pending;
  assert.deepEqual(r.notices, ["Signals: resubmit sent"]);
});

test("webhook: console shows only the videoId and status, never key, URL or headers", async () => {
  const cases: Array<() => Promise<{ status: number }>> = [ok200, () => Promise.resolve({ status: 503 }), () => Promise.reject(new Error(`failed ${URL_OK} ${KEY}`))];
  for (const respond of cases) {
    const r = recorder(respond);
    await sendResubmitWebhook(r.deps, ON, "4z2i6UsQG1k");
    assert.equal(r.logs.length, 1);
    for (const line of [...r.logs, ...r.notices]) {
      assert.ok(!line.includes(KEY), "key not logged");
      assert.ok(!line.includes("example.invalid"), "URL not logged");
      assert.ok(!line.includes("Authorization"), "headers not logged");
    }
    assert.match(r.logs[0], /^Signals: webhook 4z2i6UsQG1k (\d+|error|unknown)$/);
  }
});
