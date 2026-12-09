# Replacing a file while it is read

The engine never writes a record, a version, a manuscript file under a digest-checked write or a journal entry in place: it writes a new file beside the old one and renames it over (`atomicJson`, `replaceChecked`, `Journal.apply`, all through `renameOver` in `packages/engine/kernel/files.ts`). A reader then sees the whole old file or the whole new one. That holds as it stands on macOS and Linux; on Windows it needs the engine's help, described here.

## What Windows does

Node's `fs.rename` on Windows is libuv's `fs__rename`, which is `MoveFileExW(from, to, MOVEFILE_REPLACE_EXISTING)`; it does not ask for POSIX semantics (`FileRenameInformationEx` with `FILE_RENAME_FLAG_POSIX_SEMANTICS`). Node opens every file with `FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`. Measured on GitHub's `windows-latest` (Windows Server 2025, 10.0.26100), with one writer renaming over a file as fast as it could for two seconds and one reader at a time:

| Reader | Renames that went through | Renames refused (EPERM) | Reader's failures |
| --- | --- | --- | --- |
| open, read, wait on a 1 ms timer, close | 111 | 1500 | none |
| `fs.readFile` in a loop | 145 | 358 | none |
| `fs.stat` in a loop | 2465 | 0 | none |
| a read stream (as `fileDigest`) | 139 | 569 | none |
| another process, holding 20 ms at a time | 20 | 1013 | none |

On macOS and Linux every rename went through and no reader failed. A second run (48423163652) read the file by `fs.stat`, `fs.readFile` and `fs.open` right after each rename and before the next began, alone, with another process reading it, and with a plain reader in the same process: 3991 renames, and not one read between them failed. So on Windows:

- **The writer is refused** (EPERM) for as long as any handle to the target is open, `FILE_SHARE_DELETE` notwithstanding; `fs.stat` holds no handle that stops it. A reader that reads the file back to back holds it open nearly all the time and holds a replace off for good: `renameOver`, retrying for three seconds, gave up under such a reader in the same process (runs 48419143915 and 48423163652).
- **A reader can fail only while a replace is under way**, when the replace goes through as it opens the name. It is rare (none in the 2-second runs above), but run 48414152920 had an `fs.open` of a record fail with ENOENT, and run 48420551568 an `fs.stat` of the engine's own, which had waited out its five seconds behind replaces held off as above and then read during one; an open that finds the old file pending deletion fails with EPERM. Code that reads ENOENT as "absent" would take a real record for a missing one: `readJson(file, fallback)` would return the fallback, `currentDigest` would say the file does not exist, and `outputs.list` would leave a build out.

## What the engine does

No replace that Node offers avoids this: a POSIX-semantics rename needs a call Node does not make, and writing in place would let a reader see half a file. So the engine coordinates its own reads and replaces (`packages/engine/kernel/files.ts`, "Reading a file while it is replaced"):

- `renameOver` notes the name it is replacing while it runs, and on Windows tries a refused rename again (EPERM, EACCES, EBUSY) for up to three seconds, pausing at most 100 ms between tries, as `graceful-fs` does.
- Every read of a file the engine replaces goes through `readWhileReplaced`: `readJson`, `readReplaced` (in place of `fs.readFile` across the engine), `statReplaced`, `fileDigest` and `currentDigest`. On Windows such a read of a name being replaced first waits for that replace to end, so the engine's readers never hold off its own writer; and a read that fails with ENOENT, EPERM, EACCES or EBUSY is tried again only if a replace of that name began or ended while it read. Any other failure, and every failure where no replace was under way, is the answer at once.
- A file that is really absent is therefore reported as fast as before on every system: nothing waits on a timer. `tests/kernel/rename-over.test.ts` measures it against `fs.readFile`.
- Names are matched by their last part, lower-cased, since a reader and a writer can reach one file by differently spelled folders (an 8.3 short name, a link resolved by `realpath`). Two files of one name in different folders can make a read wait for the other's rename; they cannot make it answer wrongly.

A replace by another process is not seen this way; the engine is the one writer of its data folder and its projects' records. A reader in another process cannot see the engine's replaces either: the MCP shim (`packages/engine/doors/mcp/shim.mjs`) tries its reads of `engine.lock` and `outside-sessions.json` again a few times, for about 40 ms, before it takes either as absent; only a missing session or engine waits that long. The engine writes `outside-sessions.json` with `renameOverSync`, which retries like `renameOver`.

`tests/kernel/rename-over.test.ts` replaces a record 200 times while the engine's readers (`readJson` with a fallback, `readReplaced`, `currentDigest`, `statReplaced`, a reader holding the file open) and another process's `readFileSync`, every millisecond or so as a scanner might, read it; it fails if the fallback, an absence or an error ever reaches one of the engine's readers, or if a replace does not go through, and records what the other process met. A plain reader in the engine's own process that reads back to back is left out: it is the case above in which no replace goes through, and the engine has no such reader.
