/**
 * Optional webhook ping after "Resubmit for AI summary" (pure helpers, no Obsidian imports,
 * so they run under node:test).
 *
 * When a Resubmit flag write succeeds and both settings ("Resubmit webhook URL" and
 * "Webhook key") are non-empty, the plugin sends one POST to an external watcher/automation
 * endpoint:
 *
 *   requestUrl({ url, method: "POST", contentType: "application/json",
 *     headers: { Authorization: "Bearer <key>" },
 *     body: JSON.stringify({ source: "obsidian-signals", flagged: [videoId] }), throw: false })
 *
 * The call is fire-and-forget: it is never awaited on the flag path and never rolls the flag
 * back. The console only ever shows the videoId and the status code.
 */

export const WEBHOOK_SOURCE = "obsidian-signals";
export const NOTICE_WEBHOOK_SENT = "Signals: resubmit sent";

export function webhookFailedNotice(status: string): string {
  return `Signals: webhook failed (${status}), the flag is still set; the watcher will pick it up`;
}

export const WEBHOOK_URL_NOT_HTTPS = "Enter an https:// URL, or leave it blank to keep the webhook off.";

export type WebhookUrlCheck = "empty" | "ok" | "not-https";

/** Empty is allowed (webhook off). Anything else must be an https URL with a host. */
export function checkWebhookUrl(raw: string): WebhookUrlCheck {
  const value = raw.trim();
  if (value === "") return "empty";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "" ? "ok" : "not-https";
  } catch {
    return "not-https";
  }
}

export interface WebhookSettings {
  url: string;
  key: string;
}

/** The webhook is on only when both settings are filled and the URL is https. */
export function webhookEnabled(settings: WebhookSettings): boolean {
  return checkWebhookUrl(settings.url) === "ok" && settings.key.trim() !== "";
}

/** videoId: the note's `id` frontmatter (string or number), else the file name without `.md`. */
export function videoIdFor(frontmatter: Record<string, unknown> | null | undefined, fileName: string): string {
  const id = frontmatter?.id;
  if (typeof id === "string" && id.trim() !== "") return id.trim();
  if (typeof id === "number") return String(id);
  return fileName.replace(/\.md$/i, "");
}

export interface WebhookRequest {
  url: string;
  method: "POST";
  contentType: "application/json";
  headers: Record<string, string>;
  body: string;
  throw: false;
}

export function buildWebhookRequest(settings: WebhookSettings, videoId: string): WebhookRequest {
  return {
    url: settings.url.trim(),
    method: "POST",
    contentType: "application/json",
    headers: { Authorization: `Bearer ${settings.key.trim()}` },
    body: JSON.stringify({ source: WEBHOOK_SOURCE, flagged: [videoId] }),
    throw: false,
  };
}

export interface WebhookDeps {
  request: (req: WebhookRequest) => Promise<{ status: number }>;
  notify: (message: string) => void;
  log: (message: string) => void;
}

/**
 * Sends the webhook without waiting for it. Returns immediately. Resolves (for tests only)
 * when the response or error has been handled.
 */
export function sendResubmitWebhook(deps: WebhookDeps, settings: WebhookSettings, videoId: string): Promise<void> {
  if (!webhookEnabled(settings)) return Promise.resolve();
  const request = buildWebhookRequest(settings, videoId);
  let pending: Promise<{ status: number }>;
  try {
    pending = Promise.resolve(deps.request(request));
  } catch (error) {
    pending = Promise.reject(error);
  }
  return pending.then(
    (response) => {
      const status = typeof response?.status === "number" ? String(response.status) : "unknown";
      deps.log(`Signals: webhook ${videoId} ${status}`);
      if (typeof response?.status === "number" && response.status >= 200 && response.status < 300) {
        deps.notify(NOTICE_WEBHOOK_SENT);
      } else {
        deps.notify(webhookFailedNotice(status));
      }
    },
    () => {
      deps.log(`Signals: webhook ${videoId} error`);
      deps.notify(webhookFailedNotice("error"));
    },
  );
}
