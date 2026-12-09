# Sandbox backends

Every program a build or an analysis runs (latexmk, Pandoc, the Word exporter, an analysis's Python, the conversion of a manuscript) runs in a sandbox, on staged copies of fixed inputs. The guarantee is the same on every system:

- the project folder can be neither read nor written;
- there is no network, and no Unix socket outside the sandbox (the session bus, Docker's socket), since the service behind one acts for the person;
- writes go only to the staging folder (and to temporary folders, which macOS lets a program write and Linux gives it as its own);
- a program has a time limit and can be stopped.

A system with no backend, or one whose backend cannot run, refuses to build and says why. Nothing is run unprotected. The code is `packages/engine/outputs/sandbox.ts`; which backend a system has is `sandboxOf` in `packages/core/platform.ts`. Before the first build the engine tries the backend with the mounts a build uses (`sandboxState`); `tools.status` lists the sandbox with what it found or why it cannot run.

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

## Windows: none yet

Windows refuses to build. A backend would need all of the guarantee above, which no single switch gives:

- **A restricted token in a job object.** `CreateRestrictedToken` with the user's groups set deny-only and a low integrity level, so the program cannot write where the user can, plus write access granted to the staging folder alone (a low-integrity label on it). Reading the project would still be allowed unless its folder's ACL denies the restricted SID, which means changing the ACL of the person's own folder for the length of a build; and the network is not cut by a token. A job object gives the time limit, the kill of every child and limits on memory. The network would need a Windows Filtering Platform filter by application, which needs administrator rights to install.
- **An AppContainer.** A program in an AppContainer has no network unless it is given a capability, and reads only what its package SID is granted, so the project is unreadable without touching its ACL. Staging and the program's own folders (TeX Live, Pandoc, Python) would be granted to the container's SID. This is the closest match; the cost is that each tool's folder must be granted, and some programs (MiKTeX's package manager, LibreOffice) expect more of the profile than an AppContainer gives.
- **A container** (Windows Sandbox, or a Hyper-V or WSL 2 Linux with bubblewrap inside). The strongest isolation, but it needs a feature the person must turn on, and the tools must be installed inside it.

Until one of these is built and its tests pass on Windows, `sandboxOf("win32")` stays null.
