# 在 Windows 真机上测试 Scholay Workbench

English: [testing-on-windows.md](testing-on-windows.md)

本页写给在真实的 Windows 10 或 11 电脑上测试学术工作台、并寄回报告的人。GitHub 的 Windows 运行机已在每次改动时跑测试；真机能看到运行机看不到的东西：非管理员账户、你自己的杀毒软件、OneDrive、打印机、第二个用户，以及实际使用中的各个外壳。

这里的步骤都不碰你自己的资料：自检只用一个新建的临时文件夹，结束后删除；外壳用专为测试建的库（vault）和数据文件夹。

安装大约要一小时，自检要 10 到 20 分钟。

## 1. 要安装什么

用你平常的账户安装。下面给出的命令请在**命令提示符**（`cmd`）里运行，不要用 PowerShell。`winget` 是 Windows 10（1809 起）和 Windows 11 自带的。

1. **Node.js 23.3 或更新。** 用 64 位安装包：<https://nodejs.org/dist/v23.3.0/node-v23.3.0-x64.msi>（更新的 23.x 也可以：<https://nodejs.org/dist/latest-v23.x/>）。保持安装程序默认的文件夹 `C:\Program Files\nodejs`，因为 Obsidian 插件会到那里找 Node。装好后用 `node --version` 确认。
2. **Git**：`winget install Git.Git`（或 <https://git-scm.com/download/win>）。
3. **Pandoc**：`winget install JohnMacFarlane.Pandoc`。
4. **TeX：用 TeX Live。** 学术工作台到 `C:\texlive\<年份>\bin\windows` 找 TeX Live，这是 CTAN 安装程序建议的文件夹。
   1. 下载并运行 <https://mirror.ctan.org/systems/texlive/tlnet/install-tl-windows.exe>。
   2. 保持它建议的文件夹（`C:\texlive\2026` 或当年的年份）。完整方案可以用；较小的方案需要 XeLaTeX、latexmk 和 TeX Live 自带的 Perl：`tlmgr install xetex latexmk tlperl.windows`。
   3. 程序也会找 MiKTeX，但 MiKTeX 无法在学术工作台的沙箱里运行：它把文件放在你自己的文件夹里，运行时还会下载宏包。如果你已经装了 MiKTeX，不用卸载，再装一个 TeX Live，并在报告里说明。
5. **Python 3.12**：`winget install Python.Python.3.12`。学术工作台用它建自己的 Python 环境。
6. **LibreOffice**：`winget install TheDocumentFoundation.LibreOffice`。
7. **Tesseract**：`winget install UB-Mannheim.TesseractOCR`。保持文件夹 `C:\Program Files\Tesseract-OCR`。如果安装程序问到，在"Additional language data"里选：简体中文（Chinese (Simplified)）、繁体中文（Chinese (Traditional)）和日语（Japanese）。英语总是包含在内。
8. **Poppler**：`winget install oschwartz10612.Poppler`。打开一个**新的**命令提示符，用 `pdftotext -v` 确认。如果找不到，把 Poppler 的 `bin` 文件夹加进 `PATH`。如果打印的是 `xpdfreader` 而不是 Poppler，说明先找到了另一个 `pdftotext`（Git for Windows 可能带有 xpdf 的那个）：把 Poppler 的 `bin` 文件夹放到 `PATH` 里它的前面，并在报告里说明。
9. **Obsidian**，第 4 步要用：<https://obsidian.md/download>。

不必全部装齐：自检会列出缺少的程序，并给出引擎为每个程序建议的安装命令。但请至少装好第 1 到第 5 项。

## 2. 取得代码

1. 建一个**不在** OneDrive 里的测试文件夹，例如 `C:\ScholayTest`。
2. 在命令提示符里运行：

   ```bat
   cd /d C:\ScholayTest
   git config --global core.longpaths true
   git clone -b windows https://github.com/scholay-workbench/workbench.git
   cd workbench
   npm ci
   ```

   `npm ci` 按仓库写明的确切版本安装各个包，需要联网，要几分钟。

## 3. 自检

1. 在 `C:\ScholayTest\workbench` 里运行：

   ```bat
   npm run selftest
   ```

2. 它依次做下面这些步骤，每一步都会打印出来：
   1. 系统和 Node。
   2. 用命令行启动引擎（`scholay engine start`），并检查 `engine status`、`ops` 和 `call`。
   3. 引擎要找的每个程序：在哪里找到、什么版本；缺少的话，引擎建议的安装命令。
   4. 对外服务的端口（served door）：带令牌的 HTTP 请求（应为 200）、不带令牌的（401）、令牌错误的（401），以及一个 WebSocket 连接。
   5. 通过引擎的操作建一条文献记录和一个论文项目，并把论文正文写成一个版本。
   6. 在沙箱里把这篇论文生成 Word 文件和 PDF。
   7. 打开检查：程序文件（`setup.exe`、`run.bat`）必须在外壳被要求打开之前就被拒绝；文档（`.csv`）会被放行。自检只记下这个请求，什么也不打开。
   8. 用命令行停止引擎。
   9. 沙箱的各项保证和针对沙箱的攻击探测。共约 30 个测试，在 Windows 上几乎全部都会运行。
3. 结束后，它在你运行它的文件夹里写出 **`selftest-report.md`** 和 **`selftest-report.json`**。两个文件里没有用户名，也没有个人文件夹的路径：临时文件夹写作 `<temp>`，个人文件夹写作 `~`，账户名写作 `<user>`。寄出前请先看一遍。
4. 第 6 步的 PDF 预计会得到"Result: passed with known limits"（通过，但有已知限制），有两种情况。论文模板指定的是 macOS 自带的字体（Songti SC），所以 XeLaTeX 在 Windows 上会停下来。装在你自己文件夹里的 TeX（MiKTeX 通常如此）会被沙箱保持关闭；TeX Live 的默认位置 `C:\texlive` 在这个文件夹之外。探测那一步在 TeX 能够运行时，会不用这些字体生成一篇 LaTeX 论文的 PDF，那一次必须通过。TeX 装在你自己的文件夹里时，这一探测会跳过，并说明原因。
5. 在非管理员账户下，某次生成可能停下来，给出下面两种提示之一。两种都是预期的：
   - "Scholay's sandbox cannot read `<folder>`, and this account may not grant it (error …). An administrator can grant it once with: `…\scholay-sandbox.exe grant <folder>`"（沙盒无法读取某个文件夹，这个账户无权授予；管理员可以运行一次这条命令授予）
   - "Scholay's sandbox needs `<folder>` to be listable for the programs under it, and this account may not allow it (error …). An administrator can allow it once, for that folder alone, with: `…\scholay-sandbox.exe allow <folder>`"（沙盒需要能列出某个文件夹，这个账户无权允许；管理员可以运行一次这条命令，只为这一个文件夹允许。这个文件夹常常是 `C:\` 或 `C:\texlive`）

   这时：
   1. 把这条提示抄进报告。
   2. **以管理员身份**打开一个命令提示符，原样运行提示里给的那条命令，然后关掉它。
   3. 回到普通的命令提示符，以你平常的用户身份再运行一次 `npm run selftest`。
   4. 两份报告（授权前的和授权后的）都寄回。

## 4. 各个外壳

### 4.1 Obsidian（主要外壳）

1. 生成插件，装进一个新库，并指定一个专为测试建的数据文件夹：

   ```bat
   cd /d C:\ScholayTest\workbench
   npm run build
   mkdir C:\ScholayTest\vault
   node scripts\install-plugin.mjs C:\ScholayTest\vault C:\ScholayTest\data
   ```

2. 启动 Obsidian，选"打开本地文件夹作为仓库"（Open folder as vault），选 `C:\ScholayTest\vault`。Obsidian 询问时，选择信任作者并开启第三方插件。之后在 设置 → 第三方插件 里，"Scholay Workbench"应当是开启的。
3. 打开 设置 → Scholay Workbench。确认数据文件夹是 `C:\ScholayTest\data`，Node 指向 `C:\Program Files\nodejs\node.exe`。**截图 1：设置页。**
4. 按下面的清单逐项操作：
   1. 用命令面板（Ctrl+P）运行"Scholay Workbench: Open projects"（中文界面下为对应的中文名）。引擎启动，项目页打开，没有报错。**截图 2。**
   2. 用"New project…"新建一篇论文：类型选论文（Paper），放在 `C:\ScholayTest\projects`。项目会在新窗口里作为库打开。在那个窗口里用"New chapter"新建一章，写一段文字。
   3. 运行"Record a version now"，再运行"Open versions"，能看到这个版本。**截图 3。**
   4. 运行"Open the library"，导入一份你自选的 PDF（任何公开的论文都可以）。记录出现，正文可以读到。**截图 4。**
   5. 运行"Open the output panel"，生成"Editable copy"（Word）。生成结束时是一个候选版本（candidate）。打开文件，Word 或 LibreOffice 会打开这个 `.docx`。**截图 5：输出面板。**
   6. 再开始一次生成，在它运行时停止它。生成显示为已停止。在任务管理器里，不应有残留的 `xelatex.exe`、`pandoc.exe` 或 `scholay-sandbox.exe`。
   7. 开始一次生成，在它运行时关掉 Obsidian。再启动 Obsidian，重新生成一次，这一次应当通过。
   8. 在 设置 → 工具（Tools）里，看哪些列为已找到、哪些列为缺少。**截图 6。**
   9. 把 Obsidian 的语言改成中文（设置 → 关于 → 语言），重启 Obsidian。学术工作台的页面变成中文。**截图 7。**

### 4.2 桌面应用

桌面应用在 [workbench-desktop](https://github.com/scholay-workbench/workbench-desktop) 里开发。它的 Windows 安装包是它 `windows` 分支上某次 CI 运行产出的构件（artifact）：

- **运行：** <https://github.com/scholay-workbench/workbench-desktop/actions/runs/48446737340>（它带的引擎是从主仓库 `windows` 分支的 `eb00637` 生成的）。
- **构件：** `scholay-workbench-windows-unsigned`，约 276 MB，里面有安装程序 `Scholay Workbench-Setup-0.1.0-x64.exe` 和压缩包 `Scholay Workbench-0.1.0-win.zip`。

构件要在那次运行的页面上、"Artifacts"下面下载，下载的人必须登录 GitHub（不需要特别的权限，但 GitHub 只把构件给已登录的账户）。构件在仓库的保留期结束后会被删除（这次运行是 90 天，即 2027 年 3 月）。如果链接里已经没有构件，请要一次新的运行。

安装包**没有签名**。Windows SmartScreen 会警告（"Windows 已保护你的电脑"）：选"更多信息"（More info），再选"仍要运行"（Run anyway）。你的杀毒软件也可能警告；请在报告里说明。

桌面应用自带引擎，用它自己的 Node 运行引擎（把应用的程序当作 Node 运行），所以不用为它设置引擎或 Node。它按引擎写在数据文件夹里的锁文件（`engine.lock`）找这个文件夹的引擎：已有引擎在运行就连上它，没有就启动自带的那个。不指定数据文件夹时，它用引擎的默认位置 `%APPDATA%\Scholay Workbench`。这次测试请始终指定测试用的数据文件夹。

1. 用安装程序安装，或把压缩包解压到一个单独的文件夹，例如 `C:\ScholayTest\desktop`。安装程序只为你的账户安装，默认装在 `%LOCALAPPDATA%\Programs\Scholay Workbench`，也可以选别的文件夹。如果最后一页提供"运行"应用的选项，请取消勾选：那样启动会用默认的数据文件夹。
2. 关掉 Obsidian（4.1 里的），等一分钟，让它的引擎停止，好让应用启动它自带的引擎。如果还有 Obsidian 窗口在用 `C:\ScholayTest\data`，应用会连上 Obsidian 的引擎。然后在命令提示符里运行：

   ```bat
   "%LOCALAPPDATA%\Programs\Scholay Workbench\Scholay Workbench.exe" --data-dir C:\ScholayTest\data --profile-dir C:\ScholayTest\desktop-profile
   ```

   （用压缩包的话：`"C:\ScholayTest\desktop\Scholay Workbench.exe"`，加上同样两个选项。）`--profile-dir` 让应用自己的设置和日志与数据文件夹分开；两者不能互相包含。
3. 窗口左边是项目的文件，右边是学术工作台的页面。项目页列出 4.1 里建的论文。**截图 8。**
4. 打开文献库，用"Import files…"（导入文件）。应当弹出系统的文件对话框；选一个 PDF。这个对话框还从没在测试里出现过，所以请说明它有没有出现、记录有没有建成。
5. 打开 4.1 里建的论文，生成它的"Editable copy"（可编辑稿，Word）。打开文件，Word 或 LibreOffice 会打开这个 `.docx`。PDF（"Review copy"，审阅稿）预计会因为论文模板的 macOS 字体而停下，和自检第 6 步一样。
6. 关闭应用。它的引擎在任务管理器里显示为第二个 `Scholay Workbench.exe`，而不是 `node.exe`。最后一个使用它的程序退出约一分钟后，引擎会自己停止。请说明两分钟后它是否还在运行。
7. 如果有失败，抄下提示，并寄回 `C:\ScholayTest\desktop-profile\logs\engine.log`（应用启动的引擎的日志）的末尾。

### 4.3 VS Code

扩展在 [workbench-vscode](https://github.com/scholay-workbench/workbench-vscode) 里开发。它的 `.vsix` 文件是它 `windows` 分支上某次 CI 运行产出的构件：

- **运行：** <https://github.com/scholay-workbench/workbench-vscode/actions/runs/48443778345>（它的测试在 Windows、macOS 和 Linux 上，对 `eb00637` 的引擎运行）。
- **构件：** `scholay-workbench-vsix`，约 0.5 MB，里面是 `scholay-workbench.vsix`。下载方式和过期规则与桌面安装包相同（这里也是 2027 年 3 月）。

扩展不带引擎。它连上为它的数据文件夹运行的引擎；没有引擎在运行时，只启动设置里指定的那个，不启动别的。它需要 VS Code 1.100 或更新的版本，并且不在你没有信任的文件夹里运行。

1. 下载构件并解压。在 VS Code 里打开 扩展 → "…" → "从 VSIX 安装…"（Install from VSIX…），选 `scholay-workbench.vsix`。
2. 打开**用户**设置（文件 → 首选项 → 设置，"用户"标签页；不是"工作区"：引擎和 Node 的设置按机器设置，文件夹自己的设置不能设它们）。搜索"Scholay"，设置：
   - `scholay.enginePath`：`C:\ScholayTest\workbench\dist\plugin\engine.mjs`（它是 4.1 里的 `npm run build` 生成的）；
   - `scholay.dataFolder`：`C:\ScholayTest\data`。留空的话，会用引擎的默认位置 `%APPDATA%\Scholay Workbench`；
   - `scholay.nodePath`：留空。这时扩展用 `C:\Program Files\nodejs\node.exe` 启动引擎，没有的话用 `%LOCALAPPDATA%\Programs\nodejs\node.exe`，再没有就用 `PATH` 上找到的 `node`。它必须是 Node 23.3 或更新。只有你的 Node 在别处时才设置它；
   - `scholay.recordOnSave`：保持开启。
3. 如果 Obsidian 还开着 `C:\ScholayTest\data`，扩展会连上 Obsidian 的引擎，什么也不启动。两种情况都可以；请说明是哪一种。
4. 打开文件夹 `C:\ScholayTest\projects\<你的论文>`（含有 `scholay.project.json` 的那个文件夹），并信任它。活动栏里的 Scholay 图标打开"项目"（Project）视图：各部分（Parts）、版本（Versions）、引用（Citations）和构建（Builds）。**截图 9。**
5. 编辑一章，自己保存（Ctrl+S）。会记下一个版本，显示在版本下面。自动保存不算。
6. 在命令面板（Ctrl+Shift+P）里运行"Scholay: Build…"（构建…），选"Editable copy"。结束后，从构建一栏打开输出：Word 或 LibreOffice 会打开这个 `.docx`。
7. 运行"Scholay: Open the panel"（打开面板），再运行"Scholay: Open the library"（打开资源库）。文献库页面显示在 VS Code 里。**截图 10。**
8. 如果有失败，抄下提示。扩展启动的引擎的日志是扩展日志文件夹里的 `engine.log`：运行"Developer: Open Extension Logs Folder"可以找到它。

## 5. 能做的话，再做这些检查

每一项都能看到 GitHub 运行机看不到的东西。能做几项就做几项，并说明跳过了哪些。

1. **打印机。** 装一台网络打印机，或使用"Microsoft Print to PDF"。再运行一次自检，然后查看打印机的队列：不应出现来自测试的任务。
2. **OneDrive。** 如果你的"文档"文件夹在 OneDrive 里，在那里建一个项目（4.1 第 2 步），然后生成。说明生成是通过了还是被拒绝了，并抄下提示。
3. **第二个账户。** 如果这台电脑上还有别的本地账户，以管理员身份打开命令提示符，运行 `C:\ScholayTest\workbench\packaging\windows-sandbox\scholay-sandbox.exe grant C:\Users\<另一个账户>`。它必须被拒绝。抄下它打印的内容。
4. **杀毒软件。** 说明运行的是哪个杀毒软件：Windows Defender 还是别的。说明它有没有警告 `scholay-sandbox.exe`、有没有拦截它、有没有让生成变慢（给出报告里的用时）。
5. **Windows 错误报告。** 自检之后，查看 `C:\ProgramData\Microsoft\Windows\WER\ReportQueue`。按文件夹的时间判断，测试期间有没有在那里新建文件夹，并说明结果。

## 6. 要寄回什么

1. 每一次自检的 `selftest-report.md` 和 `selftest-report.json`（如果有管理员授权，授权前后各一份）。
2. 上面提到的截图（1 到 7；如果试了那两个外壳，还有 8 到 10）。文件按编号命名，例如 `3-versions.png`。
3. 你看到的每一条错误提示的原文。请复制成文字，不要截图：Obsidian 里的提示、命令提示符的输出、对话框都算。
4. 关于这台电脑的几行说明：
   - Windows 的版本和版本号（设置 → 系统 → 关于）；
   - 你的账户是不是管理员；
   - 用的是什么杀毒软件；
   - "文档"文件夹在不在 OneDrive 里；
   - 用户名或个人文件夹的路径里有没有中文等非英文字符或空格。报告里也会说明这一点，但不写出名字。
5. 跳过了哪些项目，为什么。

请不要寄 `C:\ScholayTest\data` 或测试库里的任何东西：里面是测试自己的记录，用不上。
