/**
 * Asking the person before the engine bundle is downloaded, and doing it
 * (engine-bundle.ts). The person is told what is downloaded, from where, how
 * large it is and where it goes; nothing is fetched without their word.
 */
import { App, Modal, Notice, Setting, requestUrl } from "obsidian";
import { BundleError, bundleState, bundleUrl, expectedBundle, installBundle, type BundleInfo } from "./engine-bundle.ts";
import { releasesPage } from "./needs.ts";
import { t, tError } from "./i18n.ts";

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

function ask(app: App, info: BundleInfo, url: string, folder: string, state: "missing" | "other"): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    new (class extends Modal {
      override onOpen() {
        this.setTitle(state === "missing" ? t("Scholay Workbench needs its engine") : t("Scholay Workbench needs the engine of its version"));
        this.contentEl.createEl("p", {
          text: t("The plugin was installed without its engine, or an update replaced the plugin only. Download engine {version} ({size} MB) from the plugin's release?", { version: info.version, size: megabytes(info.bytes) }),
        });
        const list = this.contentEl.createEl("ul");
        list.createEl("li", { text: t("From: {url}", { url }) });
        list.createEl("li", { text: t("Into: {folder}", { folder }) });
        list.createEl("li", { text: t("Its SHA-256 is checked against the digest this plugin carries before anything is written: {sha}", { sha: info.sha256 }) });
        if (state === "other")
          this.contentEl.createEl("p", {
            text: t("Close every other vault that uses Scholay before you download, and reload the plugin afterwards: an engine that is running keeps working from the files it started with."),
          });
        this.contentEl.createEl("p", { text: t("An engine already there is moved aside into .engine-previous in the same folder. Nothing outside the plugin's folder is touched.") });
        new Setting(this.contentEl)
          .addButton((b) => b.setButtonText(t("Not now")).onClick(() => this.close()))
          .addButton((b) =>
            b
              .setButtonText(t("Download"))
              .setCta()
              .onClick(() => {
                answered = true;
                resolve(true);
                this.close();
              }),
          );
      }
      override onClose() {
        if (!answered) resolve(false);
        this.contentEl.empty();
      }
    })(app).open();
  });
}

/**
 * Offers the engine bundle when this build expects one and it is not beside
 * the plugin. With `always`, says so also when there is nothing to do.
 */
export async function offerEngine(app: App, pluginDir: string, always = false): Promise<boolean> {
  const info = expectedBundle();
  if (!info) {
    if (always) new Notice(t("This plugin was built from source; its engine is put beside it by the install script, not downloaded."), 10000);
    return false;
  }
  const state = bundleState(pluginDir, info);
  if (state === "present") {
    if (always) new Notice(t("Engine {version} is already beside the plugin.", { version: info.version }), 8000);
    return false;
  }
  const url = bundleUrl(releasesPage, info);
  if (!(await ask(app, info, url, pluginDir, state))) return false;
  const notice = new Notice(t("Downloading Scholay's engine {version}…", { version: info.version }), 0);
  try {
    const response = await requestUrl({ url, method: "GET", throw: false });
    if (response.status !== 200) throw new Error(t("The release answered {status} for {url}.", { status: response.status, url }));
    const { files } = installBundle(pluginDir, info, new Uint8Array(response.arrayBuffer));
    notice.hide();
    new Notice(t("Engine {version} is in place ({files} files). Reload the plugin to start it.", { version: info.version, files }), 15000);
    return true;
  } catch (e) {
    notice.hide();
    new Notice(e instanceof BundleError ? tError(e) : t("The engine could not be downloaded: {reason}", { reason: e instanceof Error ? e.message : String(e) }), 20000);
    return false;
  }
}
