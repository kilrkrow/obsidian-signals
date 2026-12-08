import { Notice, requestUrl, TFile, type App } from "obsidian";
import { sendResubmitWebhook, videoIdFor, type WebhookRequest, type WebhookSettings } from "./webhook";

/**
 * Fire-and-forget webhook after a successful Resubmit flag write. Never awaited by the caller,
 * never rolls the flag back. Does nothing unless both settings are filled and the URL is https.
 */
export function pingResubmitWebhook(app: App, file: TFile, settings: WebhookSettings): void {
  const videoId = videoIdFor(app.metadataCache.getFileCache(file)?.frontmatter ?? null, file.name);
  void sendResubmitWebhook(
    {
      request: (req: WebhookRequest) => requestUrl(req),
      notify: (message) => new Notice(message),
      // Only the videoId and the status code are logged (built in sendResubmitWebhook).
      log: (message) => console.log(message),
    },
    settings,
    videoId,
  );
}
