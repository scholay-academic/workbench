// Walks docs/first-project.md in a real Obsidian, with the plugin installed from a release's zip.
//   node scripts/obsidian-walk.mjs --obsidian <Obsidian's program> --plugin <scholay-workbench-<v>.zip, or the folder it holds>
//        --examples <a checkout of workbench-examples> --work <a new folder> [--data <data folder>] [--port 9333]
//        [--no-doi] [--keep-open]
// It makes a vault in <work>/vault, puts the plugin's folder into it as a person would, starts Obsidian on a profile
// of its own (<work>/profile, never the person's), and does the guide's steps through the plugin's own pages,
// dialogs and commands over the DevTools protocol: new project, the sample, a recorded version, three datasets,
// the cleaning step, a work by its DOI, a citation, the PDF and the Word file. Without --data the engine uses the
// system's data folder, as a first install does: pass --data on a machine that has real work in it.
// What a step cannot do through the page it says: the cleaning step is called as an operation (the guide starts it
// from an assistant), and files are copied by this script where the guide uses a terminal.
// It writes <work>/report.json, <work>/report.md and a screenshot per step, and exits 1 when a step failed.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const flag = (name) => process.argv.includes(`--${name}`);
const need = (name) => arg(name) ?? (console.error(`Name --${name}`), process.exit(2));
const obsidian = need("obsidian");
const pluginSource = path.resolve(need("plugin"));
const examples = path.resolve(need("examples"));
const work = path.resolve(need("work"));
const dataDir = arg("data") ? path.resolve(arg("data")) : null;
const port = Number(arg("port") ?? 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (fs.existsSync(work) && fs.readdirSync(work).length) {
  console.error(`${work} is not empty: name a new folder`);
  process.exit(2);
}
const vault = path.join(work, "vault");
const profile = path.join(work, "profile");
const shots = path.join(work, "shots");
for (const d of [vault, profile, shots]) fs.mkdirSync(d, { recursive: true });

// ---- the report
const steps = [];
/** Where the guide says one thing and the plugin does another, without a step failing. */
const differs = [];
let projectId = "";
let projectRoot = "";
let inVault = "";
let dataFolder = "";
const facts = {};
let failed = false;
let cdp = null;
let shotNo = 0;
async function shot(name) {
  if (!cdp) return;
  try {
    const r = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shots, `${String(++shotNo).padStart(2, "0")}-${name}.png`), Buffer.from(r.data, "base64"));
  } catch {
    /* a screenshot is evidence, not a step */
  }
}
class KnownLimit extends Error {}
async function step(name, fn, { fatal = false } = {}) {
  const started = Date.now();
  const row = { name, ok: false, seconds: 0, detail: "" };
  steps.push(row);
  try {
    row.detail = String((await fn()) ?? "");
    row.ok = true;
  } catch (e) {
    row.detail = e?.message ?? String(e);
    // A limit the guide states is reported as one, not as a pass and not as a failure.
    if (e instanceof KnownLimit) row.limit = row.ok = true;
    else failed = true;
  }
  row.seconds = Math.round((Date.now() - started) / 100) / 10;
  console.log(`${row.limit ? "LIMIT" : row.ok ? "ok  " : "FAIL"} ${name} (${row.seconds}s)${row.detail ? `\n     ${row.detail.split("\n").join("\n     ")}` : ""}`);
  await shot(name.replace(/[^a-z0-9]+/gi, "-").toLowerCase());
  if (!row.ok && fatal) await finish();
  return row.ok;
}

// ---- the DevTools protocol, over Node's own WebSocket
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiting = new Map();
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      const w = msg.id && this.waiting.get(msg.id);
      if (!w) return;
      this.waiting.delete(msg.id);
      msg.error ? w.reject(new Error(msg.error.message)) : w.resolve(msg.result);
    });
  }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("The DevTools socket did not open")), { once: true });
    });
    return new Cdp(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}
/** Runs the body of an async function in Obsidian's window and returns what it returns. */
async function page(body, args = {}) {
  const r = await cdp.send("Runtime.evaluate", {
    expression: `(async (a) => { ${body} })(${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function until(what, fn, seconds = 30, every = 500) {
  const end = Date.now() + seconds * 1000;
  let last;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}${last ? ` (${last.message})` : ""}${await noticesNote()}`);
    await sleep(every);
  }
}
const noticesNote = async () => {
  try {
    const n = await page(`return (window.__walk?.notices ?? []).slice(-4)`);
    return n.length ? `\nNotices shown: ${n.join(" | ")}` : "";
  } catch {
    return "";
  }
};
const call = (name, input = {}) => page(`return await window.__walk.plugin().link.call(a.name, a.input)`, { name, input });
const command = (id) => page(`return app.commands.executeCommandById("scholay-workbench:" + a.id)`, { id });
/** Clicks the first visible button whose text or label is this, inside a selector. */
const click = (text, within = "body") =>
  page(
    `const b = [...document.querySelectorAll(a.within + " button")].find((x) => (x.textContent.trim() === a.text || x.getAttribute("aria-label") === a.text) && x.offsetParent !== null);
     if (!b) return false; b.click(); return true;`,
    { text, within },
  );

// ---- the end
let child = null;
async function finish() {
  const report = { differs, system: `${process.platform} ${os.release()} ${process.arch}`, node: process.version, obsidian, plugin: pluginSource, facts, steps, passed: !failed };
  fs.writeFileSync(path.join(work, "report.json"), JSON.stringify(report, null, 2));
  const md = [
    `# A first project, walked in Obsidian`,
    ``,
    `- System: ${report.system}; Node ${report.node}`,
    ...Object.entries(facts).map(([k, v]) => `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`),
    `- Result: ${failed ? "a step failed" : steps.some((s) => s.limit) ? "passed, with the known limits below" : "every step passed"}`,
    ...differs.map((d) => `- Differs from the guide: ${d}`),
    ``,
    `| Step | Result | Seconds | What it found |`,
    `| --- | --- | --- | --- |`,
    ...steps.map((s) => `| ${s.name} | ${s.limit ? "known limit" : s.ok ? "passed" : "**failed**"} | ${s.seconds} | ${s.detail.replace(/\|/g, "\\|").replace(/\n/g, "<br>")} |`),
    ``,
  ].join("\n");
  fs.writeFileSync(path.join(work, "report.md"), md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  if (!flag("keep-open")) {
    try {
      // The engine stops itself a minute after its last client; ask it now, so that nothing is left running.
      const soon = (p) => Promise.race([p.catch(() => {}), sleep(5000)]);
      if (cdp) await soon(page(`try { await window.__walk.plugin().link.call("engine.stop", {}); } catch {}`));
      if (cdp) await soon(cdp.send("Browser.close"));
    } catch {
      /* closing is best effort */
    }
    await sleep(1500);
    if (child && child.exitCode === null) child.kill();
  }
  console.log(`\n${failed ? "A step failed" : steps.some((s) => s.limit) ? "Passed, with known limits" : "Every step passed"}. Report: ${path.join(work, "report.md")}`);
  process.exit(failed ? 1 : 0);
}

// ---- 1. the plugin from the release, into a vault made for the purpose
await step(
  "Put the release's plugin into a new vault",
  async () => {
    const plugins = path.join(vault, ".obsidian", "plugins");
    fs.mkdirSync(plugins, { recursive: true });
    if (fs.statSync(pluginSource).isDirectory()) fs.cpSync(pluginSource, path.join(plugins, "scholay-workbench"), { recursive: true });
    else if (process.platform === "win32") execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", pluginSource, "-C", plugins]);
    else execFileSync("unzip", ["-q", pluginSource, "-d", plugins]);
    const dir = path.join(plugins, "scholay-workbench");
    for (const f of ["main.js", "manifest.json", "styles.css", "engine.mjs"]) if (!fs.existsSync(path.join(dir, f))) throw new Error(`The plugin's folder has no ${f}`);
    facts["Plugin"] = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).version;
    // Turning the plugin on, as Settings → Community plugins does.
    fs.writeFileSync(path.join(vault, ".obsidian", "community-plugins.json"), JSON.stringify(["scholay-workbench"]));
    if (dataDir) fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify({ dataDir }, null, 2));
    fs.writeFileSync(path.join(profile, "obsidian.json"), JSON.stringify({ vaults: { walk0000walk0000: { path: vault, ts: Date.now(), open: true } } }));
    return `plugin ${facts["Plugin"]} in ${path.relative(work, dir)}`;
  },
  { fatal: true },
);

await step(
  "Start Obsidian on that vault",
  async () => {
    const args = [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
    child = spawn(obsidian, args, { stdio: "ignore", env: { ...process.env, ...(dataDir ? { SCHOLAY_DATA_DIR: dataDir } : {}) } });
    child.on("error", (e) => console.error(`Obsidian did not start: ${e.message}`));
    const target = await until(
      "Obsidian's window",
      async () => {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json();
        return list.find((t) => t.type === "page" && t.url.startsWith("app://obsidian.md"));
      },
      90,
      1000,
    );
    cdp = await Cdp.open(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await until("the vault to open", () => page(`return typeof app !== "undefined" && !!app.vault && !!app.workspace`), 60);
    await page(`
      window.__walk = { notices: [], plugin: () => app.plugins.plugins["scholay-workbench"] };
      new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains("notice")) window.__walk.notices.push(n.textContent.trim()); })
        .observe(document.body, { childList: true, subtree: true });
      try { const w = require("@electron/remote").getCurrentWindow(); w.show(); w.focus(); w.setContentSize(1440, 900); } catch (e) { window.__walk.remote = String(e); }
    `);
    // A window behind others is "hidden" to the page, and Obsidian then opens no dialog.
    await cdp.send("Page.bringToFront").catch(() => {});
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    facts["Window"] = await page(`return document.visibilityState + (window.__walk.remote ? "; " + window.__walk.remote : "")`);
    facts["Obsidian"] = await page(`return (navigator.userAgent.match(/obsidian\\/([\\d.]+)/i) ?? [])[1] ?? navigator.userAgent`);
    return `Obsidian ${facts["Obsidian"]}`;
  },
  { fatal: true },
);

await step(
  "Trust the vault and turn the plugin on",
  async () => {
    // A vault with a plugin in it opens in restricted mode and asks; the person answers the dialog.
    const asked = await until("the trust dialog or the plugin", () => page(`return window.__walk.plugin() ? "on" : [...document.querySelectorAll(".modal button")].some((b) => /Trust/.test(b.textContent)) ? "asked" : ""`), 30);
    if (asked === "asked") await page(`[...document.querySelectorAll(".modal button")].find((b) => /Trust/.test(b.textContent)).click()`);
    await until("the plugin to load", () => page(`return !!window.__walk.plugin()`), 30);
    // Trusting opens the settings; close it as a person would.
    // Trusting opens the settings in a window of their own; dialogs then open there. Close it as a person would.
    await sleep(1500);
    const others = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).filter((t) => t.type === "page" && t.url === "about:blank");
    for (const t of others) await fetch(`http://127.0.0.1:${port}/json/close/${t.id}`);
    await page(`document.querySelector(".modal-container .modal-close-button")?.click()`);
    await sleep(500);
    await cdp.send("Page.bringToFront").catch(() => {});
    return asked === "asked" ? "answered Obsidian's trust dialog" : "the plugin was on already";
  },
  { fatal: true },
);

await step(
  "The plugin starts its engine",
  async () => {
    const v = await until("the engine to answer", () => call("system.version"), 90, 1500);
    facts["Engine"] = `${v.engine ?? v.version ?? JSON.stringify(v)}`;
    const s = await page(`const p = window.__walk.plugin(); return { dataDir: p.settings.dataDir, nodePath: p.settings.nodePath, workbench: p.workbench }`);
    dataFolder = s.dataDir;
    if (dataDir && path.resolve(s.dataDir) !== dataDir) throw new Error(`The plugin uses ${s.dataDir}, not ${dataDir}`);
    facts["Data folder"] = dataDir ? "<work>/data (named for this run)" : "the system's (a first install)";
    const tools = await call("tools.status").catch((e) => ({ error: e.message }));
    const rows = Array.isArray(tools) ? tools : (tools.tools ?? []);
    // Scholay's own Python environments (install: "scholay") are made when first needed; the rest are the system's programs.
    facts["Tools found"] = rows.filter((x) => x.found).map((x) => x.id).join(", ") || "none";
    facts["Tools not found"] = rows.filter((x) => !x.found && x.install !== "scholay").map((x) => x.id).join(", ") || "none";
    return `engine ${facts["Engine"]}; tools not found: ${facts["Tools not found"]}`;
  },
  { fatal: true },
);

// ---- 6. a paper project
await step(
  "New project… (n-back, Paper)",
  async () => {
    await command("new-project");
    await until("the New project dialog", () => page(`return !!document.querySelector(".modal input[type=text]")`), 15);
    await page(`
      const m = document.querySelector(".modal-container .modal");
      const name = m.querySelector("input[type=text]"); name.value = "n-back"; name.dispatchEvent(new Event("input", { bubbles: true }));
      const genre = m.querySelector("select"); genre.value = "paper"; genre.dispatchEvent(new Event("change", { bubbles: true }));
    `);
    await shot("new-project-dialog");
    await page(`document.querySelector(".modal-container .modal button.mod-cta").click()`);
    projectId = await until("the project to be entered", () => page(`return window.__walk.plugin().settings.currentProject || ""`), 30);
    const row = (await call("projects.list")).find((p) => p.id === projectId);
    projectRoot = row.root;
    const real = (p) => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
    if (!real(projectRoot).startsWith(real(vault) + path.sep)) throw new Error(`The project is in ${projectRoot}, outside the vault`);
    inVault = path.relative(real(vault), real(projectRoot)).split(path.sep).join("/");
    if (inVault !== "Projects/n-back") differs.push(`The guide says the project's folder is Projects/n-back; it is ${inVault}, so the guide's cp command copies the sample into another folder.`);
    for (const f of ["scholay.project.json", "manuscript/manuscript.yaml", "manuscript/chapters/01-introduction.md"]) if (!fs.existsSync(path.join(projectRoot, f))) throw new Error(`The project has no ${f}`);
    const purposes = await call("purposes.list", { projectId });
    return `${inVault} made, with the purposes ${(purposes.purposes ?? purposes).map((p) => p.name ?? p.id).join(", ")}`;
  },
  { fatal: true },
);

// ---- 7. the sample
await step("Copy the sample in and record a version", async () => {
  for (const d of ["manuscript", "data", "analysis"]) fs.cpSync(path.join(examples, "adhd-nback", d), path.join(projectRoot, d), { recursive: true });
  await until("Obsidian to see the copied files", () => page(`return !!app.vault.getAbstractFileByPath(a.inVault + "/data/participants_roster.csv") && !!app.vault.getAbstractFileByPath(a.inVault + "/manuscript/chapters/05-conclusion.md")`, { inVault }), 60);
  await command("record-version");
  const o = await until("six chapters in the manuscript", async () => {
    const m = await call("manuscript.overview", { projectId });
    const parts = m.chapters ?? [];
    return parts.length === 6 ? { parts, words: m.words ?? parts.reduce((n, p) => n + (p.words ?? 0), 0) } : null;
  });
  const notice = await page(`return window.__walk.notices.slice(-1)[0] ?? ""`);
  return `6 chapters, ${o.words} words; notice: ${notice}`;
});

// ---- 8. the data
const datasets = [
  ["participants_roster.csv", 196, "255755b1aadccd17"],
  ["nback_trials_july.csv", 21120, "3493094e49c689fe"],
  ["nback_trials_june.csv", 3040, "d646c3980c4bfb65"],
];
await step("Register the three CSV files (Output → Datasets)", async () => {
  await command("open-output");
  const found = [];
  for (const [file, rows, digest] of datasets) {
    await until("the Register a CSV… button", () => click("Register a CSV…"), 30);
    await until("the file picker", () => page(`return !!document.querySelector(".prompt input")`), 10);
    await page(`const i = document.querySelector(".prompt input"); i.value = a.file; i.dispatchEvent(new Event("input", { bubbles: true }));`, { file });
    await until(`${file} among the suggestions`, () => page(`const s = [...document.querySelectorAll(".prompt .suggestion-item")].find((x) => x.textContent.includes(a.file)); if (!s) return false; s.click(); return true;`, { file }), 10);
    const v = await until(`${file} to be registered`, async () => {
      const d = await call("datasets.list", { projectId });
      return d.versions.find((x) => (x.sourcePath ?? "").endsWith(file));
    });
    const sha = v.digest ?? "";
    if (v.rows !== rows) throw new Error(`${file}: ${v.rows} rows, the guide says ${rows}`);
    if (!sha.startsWith(digest)) throw new Error(`${file}: digest ${sha.slice(0, 16)}, the guide says ${digest}`);
    found.push(`${file}: ${v.rows} rows, ${sha.slice(0, 16)}`);
  }
  return found.join("\n");
});

// ---- 9. the cleaning step
await step("Run the cleaning step in the sandbox (as an operation; the guide starts it from an assistant)", async () => {
  const code = fs.readFileSync(path.join(projectRoot, "analysis", "structured_cleaning.py"), "utf8");
  const r = await call("analysis.run", { projectId, title: "Cleaning", code, inputs: datasets.map(([f]) => `data/${f}`) });
  const status = r.status ?? r.state;
  const dir = r.dir ?? r.folder ?? r.path ?? "";
  const outputs = (r.outputs ?? []).map((o) => o.path ?? o.name ?? o).join(", ");
  if (status && !["completed", "candidate"].includes(status)) throw new Error(`The run ended as ${status}: ${(r.stderr ?? r.error ?? "").slice(-600)}`);
  const checks = dir && fs.existsSync(path.join(dir, "outputs", "checks.md")) ? fs.readFileSync(path.join(dir, "outputs", "checks.md"), "utf8") : "";
  if (!/checks\.md/.test(outputs) && !checks) throw new Error(`No outputs/checks.md among: ${outputs || JSON.stringify(r).slice(0, 400)}`);
  return `status ${status}; outputs: ${outputs}${checks ? `\n${checks.split("\n").filter((l) => /pass|fail/i.test(l)).slice(0, 4).join("\n")}` : ""}`;
});

// ---- 10. a citation
let key = "";
if (!flag("no-doi"))
  await step("Add a work by its DOI… (Library)", async () => {
    await command("open-library");
    await until("the DOI button", () => click("Add a work by its DOI…"), 30);
    await until("the DOI dialog", () => page(`return !!document.querySelector(".modal input.scholay-text-input")`), 10);
    await page(`const i = document.querySelector(".modal input.scholay-text-input"); i.value = "10.1126/science.1736359"; i.dispatchEvent(new Event("input", { bubbles: true }));`);
    await page(`document.querySelector(".modal-container .modal button.mod-cta").click()`);
    // The engine asks before it goes to the network; the person answers.
    let asked = "";
    key = await until(
      "the work to be in the project",
      async () => {
        const q = await page(`const m = [...document.querySelectorAll(".modal-container .modal")].pop(); const b = m?.querySelector("button.mod-cta"); if (!b) return ""; const text = m.textContent.trim().slice(0, 200); b.click(); return text;`);
        if (q) asked = q;
        const c = await call("citations.candidates", { projectId, query: "Baddeley" });
        const rows = c.candidates ?? c.works ?? c;
        return rows[0]?.citekey ?? "";
      },
      60,
      1500,
    );
    if (key !== "baddeley1992working") throw new Error(`Its key is ${key}, the guide says baddeley1992working`);
    return `key ${key}${asked ? `; confirmed: ${asked}` : ""}`;
  });

if (key)
  await step("Cite it in the introduction and check the citations", async () => {
    const file = `${inVault}/manuscript/chapters/01-introduction.md`;
    await page(`await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(a.file));`, { file });
    await until("the chapter in the editor", () => page(`return app.workspace.activeEditor?.file?.path === a.file`, { file }), 15);
    const done = await page(
      `const e = app.workspace.activeEditor.editor; const at = e.getValue().indexOf("(Baddeley, 1992)"); if (at < 0) return false;
       e.replaceRange("[@" + a.key + "]", e.offsetToPos(at), e.offsetToPos(at + "(Baddeley, 1992)".length)); return true;`,
      { key },
    );
    if (!done) throw new Error("The introduction has no (Baddeley, 1992)");
    await until("the chapter to be saved", () => fs.readFileSync(path.join(projectRoot, "manuscript", "chapters", "01-introduction.md"), "utf8").includes(`[@${key}]`), 20);
    await command("record-version");
    await command("open-citations");
    const r = await until("the citation check to count it", async () => {
      const c = await call("citations.check", { projectId });
      return c.cited?.length === 1 ? c : null;
    });
    if (r.missing?.length || r.uncited?.length) throw new Error(`cited 1, without a record ${r.missing.length}, not cited ${r.uncited.length}`);
    return "1 work cited, none without a record, none uncited";
  });

// ---- 11. the builds
async function build(purposeId, label, extension) {
  await command("open-output");
  const purposes = await call("purposes.list", { projectId });
  const purpose = (purposes.purposes ?? purposes).find((p) => p.id === purposeId);
  if (!purpose) throw new Error(`The project has no purpose ${purposeId}`);
  const before = (await call("outputs.builds", { projectId })).total;
  await until(
    `Make it on the ${label} card`,
    () =>
      page(
        `const card = [...document.querySelectorAll(".scholay-purpose-card")].find((c) => c.textContent.includes(a.name)); const b = card && [...card.querySelectorAll("button")].find((x) => x.textContent.trim() === "Make it");
         if (!b) return false; b.click(); return true;`,
        { name: purpose.name },
      ),
    30,
  );
  const b = await until(
    "the build to end",
    async () => {
      const r = await call("outputs.builds", { projectId });
      return r.total > before && !r.running ? r.builds[0] : null;
    },
    900,
    2000,
  );
  await sleep(1500);
  await shot(`build-${purposeId}`);
  const out = (b.outputs ?? []).find((o) => o.path.toLowerCase().endsWith(extension));
  if (b.status !== "candidate" || !out) {
    const log = await call("outputs.log", { projectId, buildId: b.id }).catch(() => ({ text: "" }));
    fs.writeFileSync(path.join(work, `build-${purposeId}.log`), log.text);
    // The paper template names fonts macOS ships; elsewhere XeLaTeX stops at the first it does not find (the guide says so).
    const font = /fontspec Error:[\s\S]{0,120}?The font "(Times New Roman|Songti SC)" cannot be found/.exec(log.text.replace(/\(fontspec\)\s+/g, ""));
    if (font && extension === ".pdf" && process.platform !== "darwin") throw new KnownLimit(`The build ended as ${b.status}: XeLaTeX did not find the font "${font[1]}", which the paper template names and macOS ships`);
    const tail = log.text.split("\n").filter((l) => l.trim()).slice(-12).join("\n");
    throw new Error(`The build ended as ${b.status}${b.error ? `: ${b.error}` : ""}\n${(b.steps ?? []).map((s) => `${s.name ?? s.id}: ${s.status ?? s.state ?? ""}`).join("; ")}\n${tail}`);
  }
  const full = path.join(dataFolder, "candidates", projectId, b.id, out.path);
  let size = "";
  if (fs.existsSync(full)) {
    fs.copyFileSync(full, path.join(work, `n-back${extension}`));
    size = `, ${Math.round(fs.statSync(full).size / 1024)} KB`;
  } else throw new Error(`The build names ${out.path}, but ${full} is not there`);
  if (extension === ".pdf" && fs.readFileSync(full).subarray(0, 5).toString() !== "%PDF-") throw new Error("The PDF does not start as a PDF");
  const checks = b.review?.structural?.checks ?? [];
  const bad = checks.filter((c) => !c.ok);
  return `candidate ${path.basename(out.path)}${size}; automatic checks: ${checks.length - bad.length} of ${checks.length} passed${bad.length ? ` (failed: ${bad.map((c) => `${c.id}: ${c.detail}`).join("; ")})` : ""}`;
}
await step("Make it: PDF", () => build("review-copy", "PDF", ".pdf"));
await step("Make it: Editable copy (Word)", () => build("editable-copy", "Editable copy", ".docx"));

await finish();
