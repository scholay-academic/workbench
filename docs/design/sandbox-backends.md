# Sandbox backends

Every program a build or an analysis runs (latexmk, Pandoc, the Word exporter, an analysis's Python, the conversion of a manuscript) runs in a sandbox, on staged copies of fixed inputs. The guarantee is the same on every system:

- the project folder can be neither read nor written;
- there is no network, and no Unix socket outside the sandbox (the session bus, Docker's socket), since the service behind one acts for the person;
- writes go only to the staging folder (and to temporary folders, which macOS lets a program write and Linux gives it as its own);
- a program has a time limit and can be stopped.

A system with no backend, or one whose backend cannot run, refuses to build and says why. Every process a program starts ends with it on Linux (its own PID namespace) and on Windows (a job object); on macOS a stop ends the program's process group. Nothing is run unprotected. The code is `packages/engine/outputs/sandbox.ts`; which backend a system has is `sandboxOf` in `packages/core/platform.ts`. Before the first build the engine tries the backend with the mounts a build uses (`sandboxState`); `tools.status` lists the sandbox with what it found or why it cannot run.

## macOS: `sandbox-exec`

A profile written into staging for each program:

| Rule | Profile |
| --- | --- |
| Everything readable | `(allow default)` |
| No network | `(deny network*)`, which also refuses connecting or sending to a Unix socket file |
| Writes only to staging and the temporary folders | `(deny file-write*)`, then `(allow file-write* (subpath …))` for staging, `os.tmpdir()` and `/private/var/folders`, and `/dev/null`, `/dev/tty`, `/dev/fd` |
| LibreOffice's socket | its `/tmp/OSL_PIPE_…` file, written and connected to, and nothing else of the network |
| The project hidden, wherever it is | last: `(deny file-read* …)` and `(deny file-write* …)` on its path and its real path |

## Linux: bubblewrap

The same rules as mounts, namespaces and a seccomp filter (`bubblewrapArgs`, `unixSocketFilterOf`):

| Rule | bubblewrap |
| --- | --- |
| Everything readable | `--ro-bind / /`: the whole file system, read-only |
| No network | `--unshare-all`: a network namespace of its own with only its own loopback. That cuts the abstract socket names, which belong to the namespace, but not a socket file: one the file system shows (`$XDG_RUNTIME_DIR/bus`, `/var/run/docker.sock`) can be connected to, or sent a datagram by its path, through a read-only mount. So `--seccomp` loads a filter that refuses `socket(AF_UNIX, …)` with EPERM, and `socketpair` with EPERM unless it is AF_UNIX and SOCK_STREAM (type & 0xf = 1): a stream pair is connected to itself and names nothing outside, while a datagram pair could `sendto` or `connect` to any socket file. No Unix socket is then left that can reach a path: a stream socket refuses `connect` (already connected) and an address in `sendto` or `sendmsg` (the kernel answers EISCONN or EOPNOTSUPP), so those calls need no filter of their own, and seccomp could not read `sendmsg`'s address anyway. The filter also refuses io_uring (which could make a socket or connect where the filter does not see it) and another processor's ABI (a 32-bit `socketcall` hides its arguments from the filter). There is a filter for x86-64 and arm64; on another processor the sandbox refuses to build |
| LibreOffice's socket | For a program that starts LibreOffice the filter allows what LibreOffice needs: `socket(AF_UNIX, SOCK_STREAM)`, which it binds, listens and accepts on in the sandbox's own /tmp. It refuses `connect` for every family with ECONNREFUSED (which LibreOffice takes as "no other instance"), and still refuses a datagram or packet socket or pair. Its socket can be listened on; nothing outside is reached through it |
| Writes only to staging | `--bind` of the staging folder. `/tmp`, `/var/tmp` and `os.tmpdir()` are `--tmpfs`: empty, its own, gone when it ends. What it must read in a temporary folder (the folder above the program's, for a Python environment there) is bound back read-only |
| No other process reachable | `--proc /proc` in its own PID namespace, so `/proc/<pid>/cwd` of another process (which would lead into the project around any mount) does not exist; `--dev /dev` with the usual devices |
| The project hidden, wherever it is | last: `--perms 0000 --tmpfs <project> --remount-ro <project>`: an empty folder no one may list, read or write, read-only |
| Nothing more | `--cap-drop ALL`, `--new-session` (no typing into the engine's terminal), `--die-with-parent` |

bubblewrap needs unprivileged user namespaces unless it is set-uid. Ubuntu 23.10 and later refuse them through AppArmor (`kernel.apparmor_restrict_unprivileged_userns = 1`) unless a profile allows `bwrap`; Debian can turn them off (`kernel.unprivileged_userns_clone = 0`), as can `user.max_user_namespaces = 0`. When bubblewrap fails with a namespace or permission error, the engine reads these settings and names the one in the way with the value that allows them: `kernel.apparmor_restrict_unprivileged_userns` at 0 (or an AppArmor profile that lets `/usr/bin/bwrap` make user namespaces, `userns,`), `kernel.unprivileged_userns_clone` at 1, `user.max_user_namespaces` above 0. Any other failure is reported as bubblewrap gave it. The try runs once in a child process the engine does not block on, and again a minute after a failure.

The tests in `tests/outputs/sandbox.test.ts` prove each rule on the system they run on: the project, in a folder outside every temporary folder as a real one is, is refused (EACCES on Linux, EPERM on macOS), neither read, listed nor written; a server of the same machine is not reached, nor a Unix socket listening outside the temporary folders, nor a datagram Unix socket there (by `sendto` and `sendmsg` from a datagram pair, by `connect` and `send`, or by `sendto` from a stream socket or pair: the server receives nothing), also when the program is marked as starting LibreOffice; a folder outside staging and the temporary folders is not written; on Linux what was written to /tmp does not outlive the sandbox and another process's /proc entry is not there; a LaTeX paper builds to PDF and a Markdown paper to Word. Where no backend can run, the refusal and its reason are tested instead.

## Windows: an AppContainer in a job object

Scholay's own helper, `scholay-sandbox.exe` (`packaging/windows-sandbox/scholay-sandbox.c`), starts each program; the engine gives it the folders (`appContainerArgs` in `packages/core/platform.ts`) and stops a program by closing the helper's standard input.

| Rule | Windows |
| --- | --- |
| No network | An AppContainer with no network capability (`internetClient`, `privateNetworkClientServer` and the rest left out) reaches no address, this machine's own loopback servers included: Windows refuses an AppContainer the loopback unless it is exempted, which Scholay never does. The helper's one capability is Scholay's own (`scholayBuildTools`, made with `DeriveCapabilitySidsFromName`), which names no system resource |
| The project hidden, wherever it is | An AppContainer reads only what its own SID, one of its capabilities or ALL APPLICATION PACKAGES is granted, besides what the person's account is: the person's folders grant none of these, so the project and the person's own folder are closed without changing their access lists. That is checked, not assumed: before a program starts, every folder and file of the project, and the person's own folder, is checked with `AccessCheck` against the token the program will have (made with `NtCreateLowBoxToken`, the same token the system gives the process); if any of it could be read or written, nothing runs and the reason names the file |
| Writes only to staging | Staging is granted, read and write, to this run's AppContainer SID (a container of the run's own, `scholay.build.<pid>.<counter>`, so no other build's program holds it) and given a low integrity label, which an AppContainer needs to write; both are taken off when the program ends. Its temporary, home and application-data folders (`TEMP`, `TMP`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`) are folders in staging. Nothing else is granted to write |
| The tools readable | Windows' own folders and `Program Files` grant ALL APPLICATION PACKAGES read already. A tool elsewhere (TeX Live in `C:\texlive`, a Python under the person's `AppData`, a Python environment in the data folder) is granted read and execute to Scholay's capability, once: the grant stays, because a TeX tree has tens of thousands of files and taking it off and putting it back would walk them all for each build, and it lets nothing but Scholay's own containers read a program's files. The folders are the program's own: the TeX distribution's root above its `bin` folder, a Python environment and the Python it was made from, otherwise the program's folder (`windowsReadRoots`). Where the account may not change a tool folder's access list, the build is refused with the `icacls` command an administrator can run once |
| Processes contained | The program starts suspended and is put in a job object before it runs. Every process it starts is in the job and cannot leave it (no breakaway). The job kills all of them when the program ends, when the engine stops it, and when the helper ends for any reason (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`); it allows 64 processes and 4 GB of memory, and no clipboard, desktop switch, system setting or other program's window (`JOB_OBJECT_UILIMIT_*`) |
| Only the handles given | Standard input is the null device; output and errors go to the engine's log. No other handle is inherited (`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`) |
| The helper itself | Built by `packaging/windows-sandbox/build.sh` with MinGW-w64 as Ubuntu 24.04 packages it, byte for byte the same each time (no time stamp, no build path, no symbols). The file is committed; CI builds it again and compares. The engine checks its SHA-256 (`windowsSandboxSha256`) before each use and builds nothing with a file that differs |

Before the first build the engine runs the helper's own check inside the sandbox, as a build would be run: it must write its staging folder, and be refused a folder of the person's temporary folder, a server the engine opens on 127.0.0.1, and a write outside staging. A Windows where any of that does not hold (a Windows older than 10 version 1607, which has no named capabilities, or a firewall setup that lets an AppContainer through) refuses to build and says what was open.

### Why an AppContainer

- **A restricted token** (`CreateRestrictedToken`, the account's groups deny-only, low integrity) still reads whatever the account reads unless the project's own access list denies the restricted SID: closing the project would mean changing the access list of the person's folder for each build. A token cuts no network either; that needs a Windows Filtering Platform filter, which only an administrator can install.
- **A container** (Windows Sandbox, Hyper-V, WSL 2 with bubblewrap) isolates most strongly but needs a feature the person turns on, often an edition of Windows they do not have, and the tools installed again inside it.
- **An AppContainer** closes the person's files by default, has no network without a capability, and needs no administrator: only the tools' folders are granted, and those grants open program files to Scholay's containers alone. It is what browsers' and Office's sandboxes are built on. A job object adds what an AppContainer leaves out: processes that cannot outlive or escape the build, and limits.

### What it does not cover

- **Named pipes and other objects** a service of the system opens to every app container (ALL APPLICATION PACKAGES) can be reached, as a Windows Store app can reach them. A pipe of the person's own programs, made with the default access list, cannot. Scholay's own engine listens on no pipe an AppContainer may open.
- **Registry**: an AppContainer reads the parts of `HKEY_LOCAL_MACHINE` that grant ALL APPLICATION PACKAGES, as any Store app does; it reads nothing of the person's `HKEY_CURRENT_USER` but its own container's key.
- **MiKTeX** keeps its formats and package database in the person's `AppData`, closed to the sandbox, and installs missing packages over the network on first use, which the sandbox refuses: it has not been checked in the sandbox. TeX Live is.
- **LibreOffice** in an AppContainer has not been checked.

The tests in `tests/outputs/sandbox.test.ts` run on Windows: the project refused (EPERM), neither read, listed nor written; the person's own folder refused; neither a server of this machine, nor an address outside it, nor a named pipe of the person's reached; nothing written outside staging, the system's temporary folder included; a program stopped, and a program that ended leaving a process running, take every process with them; a project with one file opened to all app containers refused before anything runs; a LaTeX paper built to PDF with TeX Live and a Markdown paper to Word with Pandoc.
