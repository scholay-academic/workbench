# Testing Scholay Workbench on a Windows machine

中文版：[testing-on-windows.zh.md](testing-on-windows.zh.md)

This page is for a person who tests Scholay Workbench on a real Windows 10 or 11 machine and sends back a report. GitHub's Windows runner already runs the tests on each change. A real machine shows what the runner cannot: an account that is not an administrator, your own antivirus, OneDrive, printers, a second user, and the shells in use.

Nothing here touches your own work. The self-test uses a new temporary folder and removes it afterwards. The shells are tried with a vault and a data folder made for the test.

Allow about an hour for the installs, and 10 to 20 minutes for the self-test.

## 1. What to install

Install these with your normal account. Where a command is given, run it in **Command Prompt** (`cmd`), not PowerShell. `winget` is part of Windows 10 (since 1809) and Windows 11.

1. **Node.js 23.3 or later.** Use the 64-bit installer: <https://nodejs.org/dist/v23.3.0/node-v23.3.0-x64.msi>. A later 23.x from <https://nodejs.org/dist/latest-v23.x/> also works. Keep the installer's default folder, `C:\Program Files\nodejs`, because the Obsidian plugin looks for Node there. Check it with `node --version`.
2. **Git**: `winget install Git.Git` (or <https://git-scm.com/download/win>).
3. **Pandoc**: `winget install JohnMacFarlane.Pandoc`.
4. **TeX: TeX Live.** Scholay looks for TeX Live in `C:\texlive\<year>\bin\windows`, the folder CTAN's installer proposes.
   1. Download and run <https://mirror.ctan.org/systems/texlive/tlnet/install-tl-windows.exe>.
   2. Keep the proposed folder (`C:\texlive\2026` or the current year). The full scheme works. A smaller scheme needs XeLaTeX, latexmk and TeX Live's own Perl: `tlmgr install xetex latexmk tlperl.windows`.
   3. MiKTeX is also looked for, but it cannot run in Scholay's sandbox. It keeps its files in your own folder and downloads packages while it runs. If MiKTeX is already installed, leave it, install TeX Live as well, and say so in your report.
5. **Python 3.12**: `winget install Python.Python.3.12`. Scholay builds its own Python environments from it.
6. **LibreOffice**: `winget install TheDocumentFoundation.LibreOffice`.
7. **Tesseract**: `winget install UB-Mannheim.TesseractOCR`. Keep the folder `C:\Program Files\Tesseract-OCR`. If the installer asks, choose these languages under "Additional language data": Chinese (Simplified), Chinese (Traditional) and Japanese. English is always included.
8. **Poppler**: `winget install oschwartz10612.Poppler`. Open a **new** Command Prompt and check with `pdftotext -v`. If it is not found, add Poppler's `bin` folder to your `PATH`. If it prints `xpdfreader` rather than Poppler, another `pdftotext` was found first (Git for Windows can bring xpdf's). Put Poppler's `bin` folder before it in `PATH`, and say so in your report.
9. **Obsidian**, for step 4: <https://obsidian.md/download>.

You do not need to install everything. The self-test reports what is missing, with the command the engine suggests for each program. Please still install at least items 1 to 5.

## 2. Getting the code

1. Make a folder for the test that is **not** in OneDrive, for example `C:\ScholayTest`.
2. In Command Prompt:

   ```bat
   cd /d C:\ScholayTest
   git config --global core.longpaths true
   git clone -b windows https://github.com/scholay-workbench/workbench.git
   cd workbench
   npm ci
   ```

   `npm ci` installs the exact package versions the repository names. It needs the internet and takes a few minutes.

## 3. The self-test

1. In `C:\ScholayTest\workbench`, run:

   ```bat
   npm run selftest
   ```

2. It runs these steps, one after another, and prints each one:
   1. The system and Node.
   2. The engine is started with the command line (`scholay engine start`), and `engine status`, `ops` and `call` are checked.
   3. Each program the engine looks for: where it was found, its version, and, if it is missing, the install command the engine suggests.
   4. The served door: HTTP with the token (should be 200), without it (401) and with a wrong one (401), and a WebSocket.
   5. A library record and a paper project, made through the engine's operations, and the paper's text written as a version.
   6. A Word file and a PDF of that paper, built in the sandbox.
   7. The open check: a program file (`setup.exe`, `run.bat`) must be refused before the shell is asked to open it. A document (`.csv`) is passed on. The self-test only notes that request and opens nothing.
   8. The engine is stopped with the command line.
   9. The sandbox's guarantees and the probes of attacks on it. These are about 30 tests, and on Windows nearly all of them run.
3. When it ends, it writes **`selftest-report.md`** and **`selftest-report.json`** in the folder you ran it from. They hold no user name and no home folder: the temporary folder is written as `<temp>`, your home folder as `~`, and your account name as `<user>`. Please read them before you send them.
4. "Result: passed with known limits" is expected for the PDF of step 6 in two cases. The paper template names fonts that macOS ships (Songti SC), so XeLaTeX stops on Windows. A TeX installed inside your own folder, as MiKTeX usually is, is kept closed by the sandbox; TeX Live's default, `C:\texlive`, is outside it. The probe step builds a PDF of a LaTeX paper without those fonts when TeX can run, and that build must pass. When TeX is inside your own folder, that probe is skipped and says so.
5. With an account that is not an administrator, a build may stop with one of these messages. Both are expected:
   - "Scholay's sandbox cannot read `<folder>`, and this account may not grant it (error …). An administrator can grant it once with: `…\scholay-sandbox.exe grant <folder>`"
   - "Scholay's sandbox needs `<folder>` to be listable for the programs under it, and this account may not allow it (error …). An administrator can allow it once, for that folder alone, with: `…\scholay-sandbox.exe allow <folder>`" (the folder is often `C:\` or `C:\texlive`)

   Then:
   1. Copy that message into your report.
   2. Open a Command Prompt **as administrator**, run exactly the command the message gives, and close it.
   3. Run `npm run selftest` again, as your normal user, in the normal Command Prompt.
   4. Send both reports, the one from before the grant and the one from after it.

## 4. The shells

### 4.1 Obsidian (the main shell)

1. Build the plugin and install it into a new vault, with a data folder made for the test:

   ```bat
   cd /d C:\ScholayTest\workbench
   npm run build
   mkdir C:\ScholayTest\vault
   node scripts\install-plugin.mjs C:\ScholayTest\vault C:\ScholayTest\data
   ```

2. Start Obsidian. Choose "Open folder as vault" and pick `C:\ScholayTest\vault`. When Obsidian asks, trust the author and turn community plugins on. "Scholay Workbench" should then be turned on under Settings, Community plugins.
3. Open Settings, then Scholay Workbench. Check that the Data folder is `C:\ScholayTest\data` and that Node points to `C:\Program Files\nodejs\node.exe`. **Screenshot 1: the settings page.**
4. Run through this list:
   1. Open the command palette (Ctrl+P) and run "Scholay Workbench: Open projects". The engine starts, and the Projects page opens with no error. **Screenshot 2.**
   2. Make a new paper with "New project…", genre Paper, in `C:\ScholayTest\projects`. The project opens as a vault in a new window. In that window, use "New chapter" and type a paragraph.
   3. Run "Record a version now", then "Open versions". The version is listed. **Screenshot 3.**
   4. Run "Open the library" and import a PDF of your own choice (any public paper). Its record appears, and its text can be read. **Screenshot 4.**
   5. Run "Open the output panel" and build "Editable copy" (Word). The build ends as a candidate. Open the file: Word or LibreOffice opens the `.docx`. **Screenshot 5: the output panel.**
   6. Start another build. Stop it while it runs. The build is shown as stopped. In Task Manager, no `xelatex.exe`, `pandoc.exe` or `scholay-sandbox.exe` is left running.
   7. Start a build, and close Obsidian while it runs. Start Obsidian again and build once more. That build should pass.
   8. Under Settings, Tools, check what is listed as found and as missing. **Screenshot 6.**
   9. Change Obsidian's language to Chinese (Settings, General, Language) and restart Obsidian. Scholay's pages are now in Chinese. **Screenshot 7.**

### 4.2 The desktop application

The application is built in [workbench-desktop](https://github.com/scholay-workbench/workbench-desktop). Its Windows package is an artifact of a CI run on its `windows` branch:

- **Run:** <https://github.com/scholay-workbench/workbench-desktop/actions/runs/48446737340> (the engine it carries was built from the main repository's `windows` branch at `eb00637`).
- **Artifact:** `scholay-workbench-windows-unsigned`, about 276 MB. It holds the installer `Scholay Workbench-Setup-0.1.0-x64.exe` and the zip `Scholay Workbench-0.1.0-win.zip`.

The artifact is downloaded from the run's page, under "Artifacts", by a person signed in to GitHub (no special access is needed, but GitHub gives artifacts only to a signed-in account). Artifacts are removed when the repository's retention period ends (90 days for this run, so in March 2027). If the link no longer offers it, ask for a new run.

The package is **not signed**. Windows SmartScreen will warn ("Windows protected your PC"): choose "More info", then "Run anyway". Your antivirus may warn as well; say so in your report.

The application carries its own engine and runs it on its own copy of Node (the application's program run as Node), so you do not set an engine or a Node for it. It finds the engine for its data folder by the lock the engine writes there (`engine.lock`), attaches to one that runs, and starts its own when none does. With no data folder named, it uses the engine's default, `%APPDATA%\Scholay Workbench`. For this test, always name the test's data folder.

1. Install it with the installer, or unpack the zip into a folder of its own, for example `C:\ScholayTest\desktop`. The installer installs for your account only, by default in `%LOCALAPPDATA%\Programs\Scholay Workbench`, and lets you choose another folder. If its last page offers to start the application, untick that: started that way, it would use the default data folder.
2. Close Obsidian (from 4.1) and wait a minute, so that its engine stops and the application starts the engine it carries. If an Obsidian window still uses `C:\ScholayTest\data`, the application attaches to Obsidian's engine instead. Then, in Command Prompt:

   ```bat
   "%LOCALAPPDATA%\Programs\Scholay Workbench\Scholay Workbench.exe" --data-dir C:\ScholayTest\data --profile-dir C:\ScholayTest\desktop-profile
   ```

   (For the zip: `"C:\ScholayTest\desktop\Scholay Workbench.exe"` with the same two options.) `--profile-dir` keeps the application's own settings and its log apart from the data folder; the two must not be inside each other.
3. The window shows the project files on the left and Scholay's pages on the right. The Projects page lists the paper made in 4.1. **Screenshot 8.**
4. Open the library and use "Import files…". The system's file dialog should open; pick a PDF. This dialog has never been seen in a test, so say whether it appeared and whether the record was made.
5. Open the paper made in 4.1 and build its "Editable copy" (Word). Open the file: Word or LibreOffice opens the `.docx`. A PDF ("Review copy") is expected to stop on the paper template's macOS fonts, as in step 6 of the self-test.
6. Close the application. Its engine shows in Task Manager as a second `Scholay Workbench.exe`, not as `node.exe`. It stops by itself about a minute after the last program using it has gone. Say whether one is still running after two minutes.
7. If something fails, copy the message, and send the end of `C:\ScholayTest\desktop-profile\logs\engine.log`, the log of the engine the application started.

### 4.3 VS Code

The extension is built in [workbench-vscode](https://github.com/scholay-workbench/workbench-vscode). Its `.vsix` file is an artifact of a CI run on its `windows` branch:

- **Run:** <https://github.com/scholay-workbench/workbench-vscode/actions/runs/48443778345> (its tests ran on Windows, macOS and Linux against the engine at `eb00637`).
- **Artifact:** `scholay-workbench-vsix`, about 0.5 MB, holding `scholay-workbench.vsix`. It is downloaded and expires in the same way as the desktop package (here, March 2027).

The extension does not carry an engine. It attaches to the engine that runs for its data folder, and when none runs, it starts the one its settings name, and no other. It needs VS Code 1.100 or later, and it does not run in a folder you have not trusted.

1. Download the artifact and unpack it. In VS Code, open Extensions, then "…", then "Install from VSIX…", and choose `scholay-workbench.vsix`.
2. Open the **user** settings (File, Preferences, Settings, the "User" tab; not "Workspace": the engine and Node settings are per machine, and a folder's own settings cannot set them). Search for "Scholay" and set:
   - `scholay.enginePath`: `C:\ScholayTest\workbench\dist\plugin\engine.mjs` (made by `npm run build` in 4.1);
   - `scholay.dataFolder`: `C:\ScholayTest\data`. Left empty, it would be the engine's default, `%APPDATA%\Scholay Workbench`;
   - `scholay.nodePath`: leave it empty. The extension then starts the engine with `C:\Program Files\nodejs\node.exe`, else `%LOCALAPPDATA%\Programs\nodejs\node.exe`, else the `node` found on `PATH`. It must be Node 23.3 or later. Set it only if your Node is elsewhere;
   - `scholay.recordOnSave`: leave it on.
3. If Obsidian still has `C:\ScholayTest\data` open, the extension attaches to Obsidian's engine and starts nothing. Either way is fine; say which it was.
4. Open the folder `C:\ScholayTest\projects\<your paper>` (the folder that holds `scholay.project.json`) and trust it. The Scholay icon in the activity bar opens the "Project" view: Parts, Versions, Citations and Builds. **Screenshot 9.**
5. Edit a chapter and save it yourself (Ctrl+S). A version is recorded and shows under Versions. A save made by auto save is not one.
6. Run "Scholay: Build…" from the command palette (Ctrl+Shift+P) and choose "Editable copy". When it ends, open the output from the Builds section: the `.docx` opens in Word or LibreOffice.
7. Run "Scholay: Open the panel", then "Scholay: Open the library". The library page shows inside VS Code. **Screenshot 10.**
8. If something fails, copy the message. The log of an engine the extension started is `engine.log` in the extension's log folder: run "Developer: Open Extension Logs Folder" to find it.

## 5. Further checks, if you can

Each of these shows something GitHub's runner cannot. Do any you can, and say which ones you skipped.

1. **A printer.** Install a network printer, or use "Microsoft Print to PDF". Run the self-test again. Then check the printer's queue: no job should come from the test.
2. **OneDrive.** If your Documents folder is in OneDrive, make a project there (in 4.1, step 2) and build it. Say whether the build passed or was refused, and copy the message.
3. **A second account.** If the machine has another local account, open a Command Prompt as administrator and run `C:\ScholayTest\workbench\packaging\windows-sandbox\scholay-sandbox.exe grant C:\Users\<other account>`. It must be refused. Copy what it prints.
4. **Antivirus.** Say which antivirus runs: Windows Defender or another. Say whether it warned about `scholay-sandbox.exe`, blocked it, or slowed the builds (give the time from the report).
5. **Windows Error Reporting.** After the self-test, look in `C:\ProgramData\Microsoft\Windows\WER\ReportQueue`. Say whether a folder was made there during the test, going by its time.

## 6. What to send back

1. `selftest-report.md` and `selftest-report.json`, from each run of the self-test (before and after an administrator's grant, if there was one).
2. The screenshots named above (1 to 7, and 8 to 10 if you tried those shells). Name each file by its number, for example `3-versions.png`.
3. The text of every error message you saw, copied as text and not as a picture: the message in Obsidian, the Command Prompt's output, a dialog.
4. A few lines about the machine:
   - the Windows edition and version (Settings, System, About);
   - whether your account is an administrator;
   - the antivirus;
   - whether the Documents folder is in OneDrive;
   - whether the user name or the home folder has non-English characters or spaces. The report says so too, without the name.
5. Which items you skipped, and why.

Please do not send anything from `C:\ScholayTest\data` or the vault. They hold the test's own records, and they are not needed.
