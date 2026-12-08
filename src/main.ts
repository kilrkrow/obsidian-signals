import { Notice, Plugin, PluginSettingTab, Setting, TFile, WorkspaceLeaf } from "obsidian";
import { DEFAULT_SETTINGS, type SignalsSettings } from "./ingest";
import { SignalsView, VIEW_TYPE } from "./view";
import { DEFAULT_NOTES_FOLDER } from "./resubmit";
import {
  isEligibleNote,
  NOTICE_DISABLED,
  noticeFor,
  queueResubmit,
  installObsidianYamlParser,
  refreshResubmitButtons,
  removeAllResubmitButtons,
  setFlagWrittenHook,
} from "./resubmit-ui";
import { pingResubmitWebhook } from "./webhook-ui";
import { checkWebhookUrl, WEBHOOK_URL_NOT_HTTPS } from "./webhook";

export const RESUBMIT_COMMAND_ID = "resubmit-for-ai-summary";

export default class SignalsPlugin extends Plugin {
  settings: SignalsSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    installObsidianYamlParser();
    setFlagWrittenHook((file) => this.pingWebhook(file));
    this.register(() => setFlagWrittenHook(null));
    this.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => new SignalsView(leaf, this));
    this.addRibbonIcon("radio", "Signals", () => {
      void this.activate();
    });
    this.addCommand({
      id: "open-signals",
      name: "Open signals",
      callback: () => {
        void this.activate();
      },
    });
    this.addSettingTab(new SignalsSettingTab(this.app, this));
    this.addCommand({
      id: RESUBMIT_COMMAND_ID,
      name: "Resubmit for AI summary",
      checkCallback: (checking: boolean) => {
        if (!this.settings.resubmitEnabled) return false;
        const file = this.app.workspace.getActiveFile();
        if (!isEligibleNote(this.app, file)) return false;
        if (!checking && file) void this.resubmit(file);
        return true;
      },
    });
    // Post processors run for each rendered markdown section (Reading view and Live Preview),
    // including embeds. They only trigger a sync of the note button in open markdown views.
    this.registerMarkdownPostProcessor((el, ctx) => {
      if (!this.settings.resubmitEnabled) return;
      if (el.closest(".markdown-embed, .popover, .hover-popover")) return;
      this.scheduleButtonSync();
    });
    this.registerEvent(this.app.workspace.on("file-open", () => this.scheduleButtonSync()));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleButtonSync()));
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        this.scheduleButtonSync();
        this.refreshPanes(file);
      }),
    );
  }

  onunload(): void {
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
    removeAllResubmitButtons();
  }

  private syncQueued = false;

  /** Coalesces many triggers (post processors fire per section) into one button sync. */
  scheduleButtonSync(): void {
    if (this.syncQueued) return;
    this.syncQueued = true;
    // A microtask, not a timer: the queued state itself never depends on time.
    queueMicrotask(() => {
      this.syncQueued = false;
      refreshResubmitButtons(this.app, this.settings.resubmitEnabled);
    });
  }

  private refreshPanes(file: TFile): void {
    if (!this.settings.resubmitEnabled || file.extension !== "md") return;
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof SignalsView) void leaf.view.refresh();
    }
  }

  async resubmit(file: TFile): Promise<void> {
    if (!this.settings.resubmitEnabled) {
      new Notice(NOTICE_DISABLED);
      return;
    }
    const outcome = await queueResubmit(this.app, file);
    new Notice(noticeFor(outcome));
    this.scheduleButtonSync();
    // Fire-and-forget: never awaited, never rolls the flag back.
    if (outcome === "queued") this.pingWebhook(file);
  }

  /** Optional webhook ping (only if both webhook settings are filled and the URL is https). */
  pingWebhook(file: TFile): void {
    pingResubmitWebhook(this.app, file, {
      url: this.settings.resubmitWebhookUrl,
      key: this.settings.resubmitWebhookKey,
    });
  }

  async onSettingsChanged(): Promise<void> {
    await this.saveSettings();
    this.scheduleButtonSync();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof SignalsView) void leaf.view.refresh();
    }
  }

  async activate(): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE);
    if (existing.length) {
      this.app.workspace.revealLeaf(existing[0]);
      return;
    }
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
    this.app.workspace.revealLeaf(leaf);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

class SignalsSettingTab extends PluginSettingTab {
  plugin: SignalsPlugin;

  constructor(app: PluginSettingTab["app"], plugin: SignalsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Python")
      .setDesc("Collector interpreter. Blank uses the repo .venv.")
      .addText((text) =>
        text.setPlaceholder(".venv\\Scripts\\python.exe").setValue(this.plugin.settings.pythonPath).onChange(async (value) => {
          this.plugin.settings.pythonPath = value.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Caption browser")
      .setDesc("Browser whose YouTube cookies fill transcripts when anonymous captions are rate-limited.")
      .addText((text) =>
        text.setPlaceholder("firefox").setValue(this.plugin.settings.cookiesBrowser).onChange(async (value) => {
          this.plugin.settings.cookiesBrowser = value.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Repo root")
      .setDesc("Folder that contains youtube_inbox. Blank uses the parent of this vault.")
      .addText((text) =>
        text.setPlaceholder("path/to/obsidian-signals/collector").setValue(this.plugin.settings.repoRoot).onChange(async (value) => {
          this.plugin.settings.repoRoot = value.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(containerEl)
      .setName("Enable resubmit for AI summary")
      .setDesc(
        "Off by default. Adds a \"Resubmit for AI summary\" command and a note button that set the frontmatter flag signals_resubmit: true, and shows a \"queued\" pill on that note in the Signals pane. An external process can watch for the flag and re-collect the note.",
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.resubmitEnabled).onChange(async (value) => {
          this.plugin.settings.resubmitEnabled = value;
          await this.plugin.onSettingsChanged();
          this.display();
        }),
      );
    const folderSetting = new Setting(containerEl)
      .setName("Notes folder")
      .setDesc(
        `Vault folder the Signals pane grid lists. Default ${DEFAULT_NOTES_FOLDER}. Backup copies named <id>.prev.md or <id>.prev-<stamp>.md are not listed. Available while "Enable resubmit for AI summary" is on.`,
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_NOTES_FOLDER)
          .setValue(this.plugin.settings.notesFolder)
          .setDisabled(!this.plugin.settings.resubmitEnabled)
          .onChange(async (value) => {
            // Keep what the user typed; readers normalize it (blank means the default folder).
            this.plugin.settings.notesFolder = value;
            await this.plugin.onSettingsChanged();
          }),
      );
    folderSetting.settingEl.toggleClass("is-disabled", !this.plugin.settings.resubmitEnabled);
    new Setting(containerEl)
      .setName("Resubmit webhook URL")
      .setDesc(
        "Optional. One network call, made only when Resubmit for AI summary sets the flag on a note, and only if a webhook key is set too. Must be an https:// URL. Blank keeps the webhook off.",
      )
      .addText((text) => {
        text
          .setPlaceholder("https://example.invalid/hook")
          .setValue(this.plugin.settings.resubmitWebhookUrl)
          .onChange(async (value) => {
            const check = checkWebhookUrl(value);
            urlError.toggleClass("is-hidden", check !== "not-https");
            if (check === "not-https") return; // rejected: keep the stored value
            this.plugin.settings.resubmitWebhookUrl = value.trim();
            await this.plugin.saveSettings();
          });
      });
    const urlError = containerEl.createDiv({ cls: "signals-setting-error", text: WEBHOOK_URL_NOT_HTTPS });
    urlError.toggleClass("is-hidden", checkWebhookUrl(this.plugin.settings.resubmitWebhookUrl) !== "not-https");
    new Setting(containerEl)
      .setName("Webhook key")
      .setDesc(
        "Optional. Sent as the Authorization: Bearer header of the webhook call. Stored in this plugin's data file in the vault. Blank keeps the webhook off.",
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.plugin.settings.resubmitWebhookKey).onChange(async (value) => {
          this.plugin.settings.resubmitWebhookKey = value.trim();
          await this.plugin.saveSettings();
        });
      });
    containerEl.createEl("p", { cls: "signals-version", text: `Signals ${this.plugin.manifest.version}` });
  }
}
