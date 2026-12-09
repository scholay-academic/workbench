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
4. "Result: passed with known limits" is expected for the PDF of step 6. The paper template names fonts that macOS ships (Songti SC), so XeLaTeX stops on Windows. The probe step builds a PDF of a LaTeX paper without those fonts, and that build must pass.
5. A build may stop with a message that ends "An administrator can grant it once with: `…\scholay-sandbox.exe grant C:\texlive\…`" or "`… allow C:\`". That is expected with an account that is not an administrator.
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

The application is built in [workbench-desktop](https://github.com/scholay-workbench/workbench-desktop). Its packages will be the artifacts of its CI runs, at <https://github.com/scholay-workbench/workbench-desktop/actions>.

At the time of writing (2026-12-10) there is no Windows package, and no workflow that makes one. Skip this part until you are sent a link to a run. When you have the link:

1. Download the Windows artifact from the run, unpack it, and start the application.
2. On first start, it looks for the engine and starts one. Its window shows the library and projects. **Screenshot 8.**
3. Open the paper made in 4.1 and build its Word file. The file opens in Word or LibreOffice.
4. Close the application. In Task Manager, no `node.exe` started by it stays running for more than about a minute.

### 4.3 VS Code

The extension is built in [workbench-vscode](https://github.com/scholay-workbench/workbench-vscode). Its `.vsix` file will be an artifact of its CI runs, at <https://github.com/scholay-workbench/workbench-vscode/actions>.

At the time of writing there is no such workflow. Skip this part until you are sent a link. When you have one:

1. Install the `.vsix` with Extensions, then "…", then "Install from VSIX…".
2. In VS Code's settings, set `scholay.enginePath` to `C:\ScholayTest\workbench\dist\plugin\engine.mjs` (made by `npm run build` in 4.1). Set the data folder to `C:\ScholayTest\data`.
3. Open the folder `C:\ScholayTest\projects\<your paper>` and trust it. Scholay's side bar shows the parts, versions and purposes. **Screenshot 9.**
4. Edit a chapter and save it (Ctrl+S). A version is recorded.
5. Run "Build…" and choose Editable copy. The `.docx` opens.
6. Run "Open the panel". The library page shows inside VS Code. **Screenshot 10.**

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
