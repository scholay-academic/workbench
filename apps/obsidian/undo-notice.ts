import { Notice } from "obsidian";
import type { EngineLink } from "./engine-link.ts";
import { t, tError } from "./i18n.ts";

/**
 * A notice of a change the engine can take back. Its Undo link hands the
 * change's tokens to library.undo, the last one first.
 */
export function undoNotice(link: EngineLink, message: string, tokens: string[]) {
  const frag = document.createDocumentFragment();
  frag.createSpan({ text: message + " " });
  const undo = frag.createEl("a", { text: t("Undo"), href: "#" });
  const notice = new Notice(frag, 10_000);
  undo.onclick = async (ev) => {
    ev.preventDefault();
    notice.hide();
    try {
      for (const token of [...tokens].reverse()) await link.call("library.undo", { token });
    } catch (e) {
      new Notice(tError(e));
    }
  };
}
