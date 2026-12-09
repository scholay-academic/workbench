/*
 * scholay-sandbox.exe: Scholay Workbench's build sandbox on Windows (MIT licence, as the rest of the
 * repository; docs/design/sandbox-backends.md says why it is built this way).
 *
 *   scholay-sandbox run [--refusal FILE] [--read DIR]... [--read-listed DIR]... [--write DIR]... [--deny DIR]...
 *                       [--deny-top DIR]... [--memory MB] [--processes N] [--stop-on-input] -- PROGRAM [ARG]...
 *   scholay-sandbox check [--connect HOST:PORT]... [--resolve NAME]... [--read FILE]... [--list DIR]...
 *                         [--write FILE]... [--stat PATH]... [--long PATH]...
 *   scholay-sandbox grant FOLDER...      (a tool's folder, as a build grants it; for an administrator)
 *   scholay-sandbox allow FOLDER...      (a folder above TeX, that folder alone; for an administrator)
 *   scholay-sandbox sweep                (the profiles of runs whose helper was killed, removed)
 *   scholay-sandbox version
 *
 * `run` starts PROGRAM in an AppContainer of its own, made for this run and given no capability but
 * one of Scholay's own (which grants no network and no device): it has no network, not even this
 * machine's own servers, and it reads and writes only what the AppContainer's SID, that capability or
 * ALL APPLICATION PACKAGES are granted. Every path is taken in its long form (\\?\, links and short names
 * resolved) before it is compared, checked or changed. Before anything changes, a tool's folder that is,
 * holds or lies inside the project, or that is or holds the person's own folder or lies directly in it,
 * is refused, as is one that holds a link (a junction or symbolic link) leading out of it, whose target a grant would reach.
 * Then:
 *
 *   --write DIR      (the staging folder) is granted to this run's AppContainer SID, read and write, and
 *                    given a low integrity label, which an AppContainer needs to write; both are taken
 *                    off again when the program ends.
 *   --read DIR       (a tool's own folder) must be readable by Scholay's capability; where it is not, it is
 *                    granted read and execute to that capability once, and the grant stays (it lets
 *                    Scholay's containers read a program's files, nothing else). Anything under it whose
 *                    access list does not inherit is granted too.
 *   --read-listed DIR  the same, and each folder above it,
 *                    to the drive's root, must be listable by the capability, that folder alone, since
 *                    programs look up their own long path (TeX does, and stops where it cannot): where it
 *                    is not, an entry is added to that folder's own list, and where this account may not
 *                    add it (a drive's root), nothing runs and the reason gives the `allow` command an
 *                    administrator runs once. Every folder above is checked to be one that may be listed
 *                    before any is changed.
 *   --deny DIR       (the project) is checked, every folder and file in it, as this run's AppContainer
 *                    would be checked: if any of it grants the sandbox anything but its attributes, its
 *                    access list and (a folder) passing through, nothing is run. A folder that cannot be
 *                    listed, a name too long to check, or a link inside it that leads out refuses the run too. Reparse
 *                    points that are not links (OneDrive's cloud files) are entered like any folder.
 *   --deny-top DIR   (the person's own folder) is checked by itself the same way.
 *
 * The program runs in a job object: every process it starts is in the job and cannot leave it; the
 * job is limited in processes and memory, has no access to the clipboard, the desktop or other
 * programs' windows, and every process in it is killed when the program ends, when the helper ends
 * for any reason (the job is closed with it), or, with --stop-on-input, when the helper's standard
 * input is closed (how the engine stops a build).
 *
 * The program's exit code is the helper's, except 125, which the program could otherwise use to pass for
 * the helper: it is reported as 1. When the helper itself cannot hold the sandbox it runs nothing, writes
 * "scholay-sandbox: refused: <why>" to standard error and, with --refusal, the reason's kind, its values
 * and its text to FILE (a file the program cannot write), and exits with 125.
 *
 * `check` is run inside the sandbox by the engine's self-test: it tries each thing and prints one line
 * per try, "<what> <target> allowed" or "<what> <target> refused <error>".
 */
#define WIN32_LEAN_AND_MEAN
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <objbase.h>

#define VERSION "3"
#define REFUSED 125
#define MAX_PATHS 64
#define LONG_PATH 32768
#define ABOVE 1024

/* The documented layout of SECURITY_CAPABILITIES and the two process attributes used, named here so the
   helper builds with any Windows headers. */
typedef struct {
  PSID AppContainerSid;
  PSID_AND_ATTRIBUTES Capabilities;
  DWORD CapabilityCount;
  DWORD Reserved;
} Capabilities;
#define ATTRIBUTE_HANDLE_LIST 0x00020002
#define ATTRIBUTE_SECURITY_CAPABILITIES 0x00020009
/* PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY with PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT: a Less
   Privileged AppContainer, which is not granted what ALL APPLICATION PACKAGES is. */
#define ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY 0x0002000F
#define ALL_APPLICATION_PACKAGES_OPT_OUT 1
/* A reparse tag whose point stands for another name (a junction, a symbolic link): IsReparseTagNameSurrogate. */
#define NAME_SURROGATE(tag) (((tag) & 0x20000000) != 0)

typedef struct {
  ULONG Length;
  HANDLE RootDirectory;
  PVOID ObjectName;
  ULONG Attributes;
  PVOID SecurityDescriptor;
  PVOID SecurityQualityOfService;
} ObjectAttributes;

typedef HRESULT(WINAPI *DeriveSidFn)(PCWSTR, PSID *);
typedef HRESULT(WINAPI *CreateProfileFn)(PCWSTR, PCWSTR, PCWSTR, PSID_AND_ATTRIBUTES, DWORD, PSID *);
typedef HRESULT(WINAPI *DeleteProfileFn)(PCWSTR);
typedef HRESULT(WINAPI *GetFolderFn)(PCWSTR, PWSTR *);
typedef BOOL(WINAPI *DeriveCapabilityFn)(LPCWSTR, PSID **, DWORD *, PSID **, DWORD *);
typedef LONG(NTAPI *CreateLowBoxFn)(PHANDLE, HANDLE, ACCESS_MASK, ObjectAttributes *, PSID, ULONG, PSID_AND_ATTRIBUTES, ULONG, HANDLE *);

/** The capability every build's AppContainer holds, and which the tools' folders are granted to. */
static const wchar_t *toolsCapability = L"scholayBuildTools";
/** Windows' own capability for reading the system's registry, which a Less Privileged AppContainer otherwise cannot: programs read it to start. */
static const wchar_t *registryCapability = L"registryRead";

/* What has to be undone however the helper ends. */
static const wchar_t *granted[MAX_PATHS];
static int grantedCount = 0;
static PSID package = NULL;
static wchar_t containerName[96];
static int profileMade = 0;
static DeleteProfileFn deleteProfile = NULL;
static volatile LONG stopped = 0;

/* ---- Output: UTF-8, whatever the console's code page. ---- */

static void writeUtf8(HANDLE h, const wchar_t *text) {
  int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, NULL, 0, NULL, NULL);
  if (n <= 1) return;
  char *buf = (char *)malloc(n);
  if (!buf) return;
  WideCharToMultiByte(CP_UTF8, 0, text, -1, buf, n, NULL, NULL);
  DWORD written;
  WriteFile(h, buf, (DWORD)(n - 1), &written, NULL);
  free(buf);
}

static void say(HANDLE h, const wchar_t *fmt, ...) {
  wchar_t line[4096];
  va_list ap;
  va_start(ap, fmt);
  _vsnwprintf(line, 4095, fmt, ap);
  va_end(ap);
  line[4095] = 0;
  writeUtf8(h, line);
}

static void undo(void);

/* The values of a refusal, besides its text, for the engine to word it in the person's language. */
#define MAX_FACTS 8
static const wchar_t *factKeys[MAX_FACTS];
static wchar_t *factValues[MAX_FACTS];
static int factCount = 0;
static const wchar_t *refusalFile = NULL;

static void fact(const wchar_t *key, const wchar_t *fmt, ...) {
  if (factCount >= MAX_FACTS) return;
  wchar_t *value = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  if (!value) return;
  va_list ap;
  va_start(ap, fmt);
  _vsnwprintf(value, LONG_PATH - 1, fmt, ap);
  va_end(ap);
  value[LONG_PATH - 1] = 0;
  factKeys[factCount] = key;
  factValues[factCount++] = value;
}

/**
 * Run nothing: say why and end with 125. The kind ("allow", "grant", "open", "link", "unlisted", "inside-closed",
 * "tool-link", "tool-overlap", or "other") and the values given with fact() go, with the text, to the refusal
 * file, one "key<TAB>value" per line: that file, not standard error, which the program shares, is what the
 * engine trusts.
 */
static void refuse(const wchar_t *kind, const wchar_t *fmt, ...) {
  wchar_t why[3800];
  va_list ap;
  va_start(ap, fmt);
  _vsnwprintf(why, 3799, fmt, ap);
  va_end(ap);
  why[3799] = 0;
  undo();
  if (refusalFile) {
    HANDLE f = CreateFileW(refusalFile, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f != INVALID_HANDLE_VALUE) {
      say(f, L"kind\t%ls\n", kind);
      for (int i = 0; i < factCount; i++) {
        writeUtf8(f, factKeys[i]);
        writeUtf8(f, L"\t");
        writeUtf8(f, factValues[i]);
        writeUtf8(f, L"\n");
      }
      say(f, L"text\t%ls\n", why);
      CloseHandle(f);
    }
  }
  say(GetStdHandle(STD_ERROR_HANDLE), L"scholay-sandbox: refused: %ls\n", why);
  ExitProcess(REFUSED);
}

/* ---- Paths: compared, checked and changed only in their long form ---- */

static int startsWith(const wchar_t *s, const wchar_t *prefix) { return !wcsncmp(s, prefix, wcslen(prefix)); }

/** Whether the first n characters of two paths are the same name, as NTFS compares names (case ignored). */
static int sameName(const wchar_t *a, const wchar_t *b, size_t n) {
  if (wcslen(a) < n || wcslen(b) < n) return 0;
  return n == 0 || CompareStringOrdinal(a, (int)n, b, (int)n, TRUE) == CSTR_EQUAL;
}

/** A path's length without a trailing separator ("\\?\C:\" counts as "\\?\C:"). */
static size_t trimmed(const wchar_t *p) {
  size_t l = wcslen(p);
  while (l > 0 && p[l - 1] == L'\\') l--;
  return l;
}

/** Whether path a is folder b or lies inside it (both in long form). */
static int within(const wchar_t *a, const wchar_t *b) {
  size_t l = trimmed(b);
  return sameName(a, b, l) && (a[l] == 0 || a[l] == L'\\');
}

/** Whether path a lies directly in folder b. */
static int directlyIn(const wchar_t *a, const wchar_t *b) {
  size_t l = trimmed(b);
  if (!sameName(a, b, l) || a[l] != L'\\' || !a[l + 1]) return 0;
  const wchar_t *rest = a + l + 1;
  const wchar_t *sep = wcschr(rest, L'\\');
  return !sep || !sep[1];
}

/** A path as a person reads it: without the \\?\ prefix (\\?\UNC\server\share as \\server\share). */
static const wchar_t *shown(const wchar_t *p) {
  static wchar_t buf[4][LONG_PATH];
  static int next = 0;
  if (startsWith(p, L"\\\\?\\UNC\\")) {
    wchar_t *b = buf[next++ & 3];
    b[0] = b[1] = L'\\';
    wcsncpy(b + 2, p + 8, LONG_PATH - 3);
    b[LONG_PATH - 1] = 0;
    return b;
  }
  if (startsWith(p, L"\\\\?\\")) return p + 4;
  return p;
}

/**
 * A path in its long form, in memory of its own: the final path of what it names where it can be opened (links
 * followed, short 8.3 names made long, as NTFS names it), else its full path; either way with the \\?\ prefix, so
 * that no API stops at MAX_PATH.
 */
static wchar_t *longForm(const wchar_t *in) {
  wchar_t *full = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  wchar_t *out = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  wchar_t *plain = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  if (!full || !out || !plain) refuse(L"other", L"out of memory");
  if (startsWith(in, L"\\\\?\\")) {
    wcsncpy(full, in, LONG_PATH - 1);
    full[LONG_PATH - 1] = 0;
  } else {
    DWORD n = GetFullPathNameW(in, LONG_PATH, plain, NULL);
    if (!n || n >= LONG_PATH - 8) refuse(L"other", L"%ls is not a path the sandbox can take (error %lu)", in, GetLastError());
    if (startsWith(plain, L"\\\\"))
      _snwprintf(full, LONG_PATH - 1, L"\\\\?\\UNC\\%ls", plain + 2);
    else
      _snwprintf(full, LONG_PATH - 1, L"\\\\?\\%ls", plain);
    full[LONG_PATH - 1] = 0;
  }
  free(plain);
  size_t l = wcslen(full);
  while (l > 7 && full[l - 1] == L'\\') full[--l] = 0;
  HANDLE h = CreateFileW(full, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (h != INVALID_HANDLE_VALUE) {
    DWORD n = GetFinalPathNameByHandleW(h, out, LONG_PATH, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
    CloseHandle(h);
    if (n && n < LONG_PATH) {
      free(full);
      return out;
    }
  }
  free(out);
  return full;
}

/** Where a link leads, in long form (malloc'd), or NULL where its target is not there or cannot be opened. */
static wchar_t *linkTarget(const wchar_t *link) {
  HANDLE h = CreateFileW(link, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (h == INVALID_HANDLE_VALUE) return NULL;
  wchar_t *out = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  DWORD n = out ? GetFinalPathNameByHandleW(h, out, LONG_PATH, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) : 0;
  CloseHandle(h);
  if (!n || n >= LONG_PATH) {
    free(out);
    return NULL;
  }
  return out;
}

/** A path for a command a person types: quoted where it has a space (a quoted path never ends in a separator, which would escape the quote). */
static const wchar_t *forCommand(const wchar_t *p) {
  static wchar_t buf[2][LONG_PATH];
  static int next = 0;
  wchar_t *b = buf[next++ & 1];
  if (wcschr(p, L' ')) {
    size_t l = trimmed(p);
    _snwprintf(b, LONG_PATH - 1, L"\"%.*ls\"", (int)l, p);
  } else
    _snwprintf(b, LONG_PATH - 1, L"%ls", p);
  b[LONG_PATH - 1] = 0;
  return b;
}

/* ---- Access lists ---- */

/** A file or folder opened for its own security information: a link or other reparse point is opened itself, not followed. */
static HANDLE openItself(const wchar_t *path, DWORD access) {
  return CreateFileW(path, access, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

/** Add (GRANT_ACCESS) or take off (REVOKE_ACCESS) the explicit entries of a SID on a folder, inherited by all in it. */
static DWORD setEntry(const wchar_t *path, PSID sid, DWORD mask, ACCESS_MODE mode) {
  PACL dacl = NULL, next = NULL;
  PSECURITY_DESCRIPTOR sd = NULL;
  HANDLE h = openItself(path, READ_CONTROL);
  if (h == INVALID_HANDLE_VALUE) return GetLastError();
  DWORD r = GetSecurityInfo(h, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, &dacl, NULL, &sd);
  CloseHandle(h);
  if (r != ERROR_SUCCESS) return r;
  EXPLICIT_ACCESS_W ea;
  ZeroMemory(&ea, sizeof ea);
  ea.grfAccessPermissions = mask;
  ea.grfAccessMode = mode;
  ea.grfInheritance = mode == GRANT_ACCESS ? SUB_CONTAINERS_AND_OBJECTS_INHERIT : NO_INHERITANCE;
  ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  ea.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
  ea.Trustee.ptstrName = (LPWSTR)sid;
  r = SetEntriesInAclW(1, &ea, dacl, &next);
  if (r == ERROR_SUCCESS) r = SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, NULL, NULL, next, NULL);
  if (next) LocalFree(next);
  LocalFree(sd);
  return r;
}

/** Set a folder's integrity label from SDDL ("S:(ML;OICI;NW;;;LW)"), or take an explicit label off (NULL). */
static DWORD setLabel(const wchar_t *path, const wchar_t *sddl) {
  if (!sddl) {
    BYTE buf[sizeof(ACL) + 8];
    PACL empty = (PACL)buf;
    if (!InitializeAcl(empty, sizeof buf, ACL_REVISION)) return GetLastError();
    return SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, NULL, NULL, NULL, empty);
  }
  PSECURITY_DESCRIPTOR sd = NULL;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &sd, NULL)) return GetLastError();
  PACL sacl = NULL;
  BOOL present = FALSE, defaulted = FALSE;
  DWORD r = ERROR_INVALID_DATA;
  if (GetSecurityDescriptorSacl(sd, &present, &sacl, &defaulted) && present)
    r = SetNamedSecurityInfoW((LPWSTR)path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, NULL, NULL, NULL, sacl);
  LocalFree(sd);
  return r;
}

/**
 * What a token would be granted on a file or folder itself (a reparse point is not followed), as the system
 * checks it: MAXIMUM_ALLOWED against the object's owner, group, access list and integrity label. For an
 * AppContainer token the system grants only what both the person's account and the container (its SID, its
 * capabilities or ALL APPLICATION PACKAGES) are granted. Returns 0 where nothing is granted; *missing is set
 * where the path is not there.
 */
static DWORD grantedTo(HANDLE token, const wchar_t *path, int *missing) {
  *missing = 0;
  PSECURITY_DESCRIPTOR sd = NULL;
  HANDLE h = openItself(path, READ_CONTROL);
  if (h == INVALID_HANDLE_VALUE) {
    DWORD e = GetLastError();
    if (e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND) {
      *missing = 1;
      return 0;
    }
    fact(L"path", L"%ls", shown(path));
    fact(L"error", L"%lu", e);
    refuse(L"unreadable", L"the access list of %ls could not be read (error %lu)", shown(path), e);
  }
  DWORD r = GetSecurityInfo(h, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION, NULL, NULL, NULL, NULL, &sd);
  CloseHandle(h);
  if (r != ERROR_SUCCESS) {
    fact(L"path", L"%ls", shown(path));
    fact(L"error", L"%lu", r);
    refuse(L"unreadable", L"the access list of %ls could not be read (error %lu)", shown(path), r);
  }
  GENERIC_MAPPING mapping = {FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_GENERIC_EXECUTE, FILE_ALL_ACCESS};
  BYTE privileges[1024];
  DWORD privilegesSize = sizeof privileges;
  DWORD access = 0;
  BOOL status = FALSE;
  if (!AccessCheck(sd, token, MAXIMUM_ALLOWED, &mapping, (PPRIVILEGE_SET)privileges, &privilegesSize, &access, &status)) {
    DWORD e = GetLastError();
    LocalFree(sd);
    refuse(L"other", L"the access of the sandbox to %ls could not be checked (error %lu)", shown(path), e);
  }
  LocalFree(sd);
  return status ? access : 0;
}

static const DWORD readBits = FILE_READ_DATA | FILE_EXECUTE;

/**
 * What a closed file may grant the sandbox: its attributes, its access list and waiting on it. Anything else is
 * refused: reading or writing its data, its extended attributes, deleting it (DELETE), changing its access list
 * or owner (WRITE_DAC, WRITE_OWNER, with which a program grants itself the rest), or running it (FILE_EXECUTE: a
 * file mapped as an image or an execute-only section is read). A folder may also be passed through, but not
 * listed, added to or emptied (FILE_LIST_DIRECTORY, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY, FILE_DELETE_CHILD).
 */
static const DWORD fileHarmless = READ_CONTROL | SYNCHRONIZE | FILE_READ_ATTRIBUTES;
static const DWORD folderHarmless = READ_CONTROL | SYNCHRONIZE | FILE_READ_ATTRIBUTES | FILE_TRAVERSE;

static unsigned long long denyChecked = 0;

/** One closed file or folder, checked: refused if the sandbox would be granted more than the harmless rights. */
static void checkOne(HANDLE token, const wchar_t *path, int folder) {
  int missing = 0;
  DWORD access = grantedTo(token, path, &missing);
  if (missing) return;
  denyChecked++;
  DWORD extra = access & ~(folder ? folderHarmless : fileHarmless);
  if (extra) {
    fact(L"path", L"%ls", shown(path));
    fact(L"access", L"0x%lx", access);
    refuse(L"open", L"%ls would be open to the sandbox (access 0x%lx); nothing of it may be readable, writable, removable or changeable there", shown(path), access);
  }
}

/** A folder's entries, one at a time; a failure to list it, or a name too long to check, refuses the run (nothing under a closed folder goes unchecked). */
typedef void (*EntryFn)(HANDLE token, wchar_t *path, size_t len, const WIN32_FIND_DATAW *found, void *context);

static void eachEntry(HANDLE token, wchar_t *path, size_t len, EntryFn fn, void *context) {
  if (len + 3 >= LONG_PATH) {
    fact(L"path", L"%ls", shown(path));
    refuse(L"too-long", L"%ls has a path too long to check", shown(path));
  }
  WIN32_FIND_DATAW *found = (WIN32_FIND_DATAW *)malloc(sizeof(WIN32_FIND_DATAW));
  if (!found) refuse(L"other", L"out of memory");
  wcscpy(path + len, L"\\*");
  HANDLE h = FindFirstFileExW(path, FindExInfoBasic, found, FindExSearchNameMatch, NULL, FIND_FIRST_EX_LARGE_FETCH);
  path[len] = 0;
  if (h == INVALID_HANDLE_VALUE) {
    DWORD e = GetLastError();
    fact(L"path", L"%ls", shown(path));
    fact(L"error", L"%lu", e);
    refuse(L"unlisted", L"%ls could not be listed to check what is in it (error %lu)", shown(path), e);
  }
  do {
    if (!wcscmp(found->cFileName, L".") || !wcscmp(found->cFileName, L"..")) continue;
    size_t n = wcslen(found->cFileName);
    if (len + 1 + n + 3 >= LONG_PATH) {
      fact(L"path", L"%ls\\%ls", shown(path), found->cFileName);
      refuse(L"too-long", L"%ls\\%ls has a path too long to check", shown(path), found->cFileName);
    }
    path[len] = L'\\';
    wcscpy(path + len + 1, found->cFileName);
    fn(token, path, len + 1 + n, found, context);
    path[len] = 0;
  } while (FindNextFileW(h, found));
  DWORD e = GetLastError();
  FindClose(h);
  free(found);
  if (e != ERROR_NO_MORE_FILES) {
    fact(L"path", L"%ls", shown(path));
    fact(L"error", L"%lu", e);
    refuse(L"unlisted", L"%ls could not be listed to the end to check what is in it (error %lu)", shown(path), e);
  }
}

static void checkTree(HANDLE token, wchar_t *path, size_t len, DWORD attributes, void *root);

static void checkEntry(HANDLE token, wchar_t *path, size_t len, const WIN32_FIND_DATAW *found, void *root) {
  DWORD a = found->dwFileAttributes;
  // A link inside the project (a junction, a symbolic link) that leads out of it is refused: the check does not follow
  // it. One that leads to something inside the project is passed over, as what it leads to is checked where it is.
  // Other reparse points (OneDrive's cloud files, deduplicated files) are files and folders like any other.
  if ((a & FILE_ATTRIBUTE_REPARSE_POINT) && NAME_SURROGATE(found->dwReserved0)) {
    wchar_t *target = linkTarget(path);
    int inside = target && within(target, (const wchar_t *)root);
    free(target);
    // Its target is checked where it is; the link itself is checked here, as a grant on it would let a program repoint it.
    if (inside) {
      checkOne(token, path, (a & FILE_ATTRIBUTE_DIRECTORY) != 0);
      return;
    }
    fact(L"path", L"%ls", shown(path));
    refuse(L"link", L"%ls is a link inside a folder that must stay closed, leading out of it, and the sandbox does not check through links", shown(path));
  }
  checkTree(token, path, len, a, root);
}

/** Every folder and file under a closed folder, checked. */
static void checkTree(HANDLE token, wchar_t *path, size_t len, DWORD attributes, void *root) {
  int folder = (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  checkOne(token, path, folder);
  if (folder) eachEntry(token, path, len, checkEntry, root);
}

/**
 * Add one entry for a SID to a folder's own access list, inherited by nothing under it, with SetFileSecurityW:
 * the folder alone is changed, and nothing under it is walked (SetNamedSecurityInfoW would walk a whole drive
 * from its root). The entry goes after the folder's explicit denials and before everything else.
 */
static DWORD addFolderOnly(const wchar_t *path, PSID sid, DWORD mask) {
  DWORD need = 0;
  GetFileSecurityW(path, DACL_SECURITY_INFORMATION, NULL, 0, &need);
  if (!need) return GetLastError();
  PSECURITY_DESCRIPTOR sd = (PSECURITY_DESCRIPTOR)malloc(need);
  if (!sd) return ERROR_OUTOFMEMORY;
  DWORD r = ERROR_SUCCESS;
  PACL next = NULL;
  if (!GetFileSecurityW(path, DACL_SECURITY_INFORMATION, sd, need, &need)) {
    r = GetLastError();
    goto done;
  }
  BOOL present = FALSE, defaulted = FALSE;
  PACL dacl = NULL;
  SECURITY_DESCRIPTOR_CONTROL control = 0;
  DWORD revision = 0;
  if (!GetSecurityDescriptorDacl(sd, &present, &dacl, &defaulted) || !GetSecurityDescriptorControl(sd, &control, &revision)) {
    r = GetLastError();
    goto done;
  }
  if (!present || !dacl) {
    r = ERROR_SUCCESS; /* No access list: open to all already. */
    goto done;
  }
  ACL_SIZE_INFORMATION info;
  ZeroMemory(&info, sizeof info);
  GetAclInformation(dacl, &info, sizeof info, AclSizeInformation);
  DWORD size = info.AclBytesInUse + sizeof(ACCESS_ALLOWED_ACE) + GetLengthSid(sid);
  next = (PACL)malloc(size);
  if (!next || !InitializeAcl(next, size, dacl->AclRevision)) {
    r = next ? GetLastError() : ERROR_OUTOFMEMORY;
    goto done;
  }
  int added = 0;
  for (DWORD k = 0; k <= info.AceCount; k++) {
    PACE_HEADER ace = NULL;
    if (k < info.AceCount && !GetAce(dacl, k, (LPVOID *)&ace)) {
      r = GetLastError();
      goto done;
    }
    if (!added && (!ace || ace->AceType != ACCESS_DENIED_ACE_TYPE || (ace->AceFlags & INHERITED_ACE))) {
      if (!AddAccessAllowedAceEx(next, dacl->AclRevision, 0, mask, sid)) {
        r = GetLastError();
        goto done;
      }
      added = 1;
    }
    if (ace && !AddAce(next, dacl->AclRevision, MAXDWORD, ace, ace->AceSize)) {
      r = GetLastError();
      goto done;
    }
  }
  SECURITY_DESCRIPTOR updated;
  InitializeSecurityDescriptor(&updated, SECURITY_DESCRIPTOR_REVISION);
  SetSecurityDescriptorDacl(&updated, TRUE, next, FALSE);
  SetSecurityDescriptorControl(&updated, SE_DACL_AUTO_INHERITED | SE_DACL_PROTECTED, control & (SE_DACL_AUTO_INHERITED | SE_DACL_PROTECTED));
  if (!SetFileSecurityW(path, DACL_SECURITY_INFORMATION, &updated)) r = GetLastError();
done:
  free(next);
  free(sd);
  return r;
}

/** What a program needs of each folder above its tools: to list it and read its attributes, as finding a file's long name does. */
static const DWORD listBits = FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | FILE_TRAVERSE;

/** The folders above a path in long form, from its drive's root down: "\\?\C:\", "\\?\C:\a" for "\\?\C:\a\b". None for a network path. */
static int foldersAbove(const wchar_t *path, wchar_t out[][ABOVE], int max) {
  size_t len = wcslen(path);
  if (!startsWith(path, L"\\\\?\\") || len < 7 || path[5] != L':' || path[6] != L'\\') return 0;
  int n = 0;
  for (size_t i = 6; i < len && n < max; i++) {
    if (path[i] != L'\\') continue;
    size_t keep = i == 6 ? 7 : i;
    if (keep >= ABOVE) break;
    wcsncpy(out[n], path, keep);
    out[n][keep] = 0;
    n++;
  }
  return n;
}

static wchar_t helperPath[LONG_PATH];

/** The folders that must stay closed, in long form: the person's own folder (that folder) and the project (all in it). */
static const wchar_t *closedTops[MAX_PATHS], *closedTrees[MAX_PATHS];
static int closedTopCount = 0, closedTreeCount = 0;

/** Whether a folder is one the sandbox must not list: the person's own folder, or the project or anything in it. */
static int closed(const wchar_t *folder) {
  for (int i = 0; i < closedTopCount; i++)
    if (trimmed(folder) == trimmed(closedTops[i]) && within(folder, closedTops[i])) return 1;
  for (int i = 0; i < closedTreeCount; i++)
    if (within(folder, closedTrees[i])) return 1;
  return 0;
}

/** Whether a path in long form names a volume's root: a drive (\\?\D:), a share (\\?\UNC\server\share) or a folder a volume is mounted at. */
static int volumeRoot(const wchar_t *p) {
  size_t l = trimmed(p);
  if (startsWith(p, L"\\\\?\\UNC\\")) {
    int separators = 0;
    for (size_t i = 8; i < l; i++)
      if (p[i] == L'\\') separators++;
    return separators <= 1;
  }
  if (startsWith(p, L"\\\\?\\") && l == 6 && p[5] == L':') return 1;
  static wchar_t volume[LONG_PATH], probe[LONG_PATH];
  _snwprintf(probe, LONG_PATH - 2, L"%.*ls\\", (int)l, p);
  probe[LONG_PATH - 2] = 0;
  if (!GetVolumePathNameW(probe, volume, LONG_PATH)) return 0;
  size_t v = trimmed(volume);
  const wchar_t *a = startsWith(volume, L"\\\\?\\") ? volume + 4 : volume;
  const wchar_t *b = startsWith(p, L"\\\\?\\") ? p + 4 : p;
  size_t av = v - (size_t)(a - volume), bl = l - (size_t)(b - p);
  return av == bl && sameName(a, b, bl);
}

/**
 * Before a tool's folder is granted: refused where it is a volume's root (a program at D:\pandoc.exe would open the
 * whole drive), where it is, holds or lies inside the project, is or holds the person's own folder, or lies directly
 * in it (Desktop, Documents, Downloads: a person's files, not a program's).
 */
static void checkToolPlace(const wchar_t *root) {
  if (volumeRoot(root)) {
    fact(L"tool", L"%ls", shown(root));
    refuse(L"tool-root", L"%ls is a drive's root, and granting it would open the whole drive to the sandbox", shown(root));
  }
  for (int i = 0; i < closedTreeCount; i++)
    if (within(root, closedTrees[i]) || within(closedTrees[i], root)) {
      fact(L"tool", L"%ls", shown(root));
      fact(L"folder", L"%ls", shown(closedTrees[i]));
      refuse(L"tool-overlap", L"%ls would be opened to the sandbox, and it is, holds or lies inside %ls, which must stay closed", shown(root), shown(closedTrees[i]));
    }
  for (int i = 0; i < closedTopCount; i++)
    if (within(closedTops[i], root) || directlyIn(root, closedTops[i])) {
      fact(L"tool", L"%ls", shown(root));
      fact(L"folder", L"%ls", shown(closedTops[i]));
      refuse(L"tool-overlap", L"%ls would be opened to the sandbox, and it is, holds or lies directly in %ls, which must stay closed", shown(root), shown(closedTops[i]));
    }
}

/**
 * A name of a file, other than this one, that lies outside the folder root, in long form (malloc'd), or NULL where it
 * has one name, or every name is inside root. A file of more than one name whose names cannot be listed counts as
 * named outside.
 */
static wchar_t *otherName(const wchar_t *path, const wchar_t *root) {
  HANDLE h = openItself(path, FILE_READ_ATTRIBUTES);
  if (h == INVALID_HANDLE_VALUE) return NULL;
  BY_HANDLE_FILE_INFORMATION info;
  BOOL ok = GetFileInformationByHandle(h, &info);
  CloseHandle(h);
  if (!ok || info.nNumberOfLinks <= 1) return NULL;
  // The names come without their volume ("\dir\file"): the volume is the path's own (\\?\C:).
  if (!startsWith(path, L"\\\\?\\") || path[5] != L':') return _wcsdup(path);
  wchar_t *name = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  wchar_t *full = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  if (!name || !full) refuse(L"other", L"out of memory");
  DWORD n = LONG_PATH - 8;
  HANDLE f = FindFirstFileNameW(path, 0, &n, name);
  if (f == INVALID_HANDLE_VALUE) {
    free(name);
    free(full);
    return _wcsdup(path);
  }
  wchar_t *out = NULL;
  do {
    _snwprintf(full, LONG_PATH - 1, L"%.6ls%ls", path, name);
    full[LONG_PATH - 1] = 0;
    if (!within(full, root)) {
      out = _wcsdup(full);
      break;
    }
    n = LONG_PATH - 8;
  } while (FindNextFileNameW(f, &n, name));
  FindClose(f);
  free(name);
  free(full);
  return out;
}

/** Before a tool's folder is granted, everything under it: no link (a grant would reach its target) and nothing that must stay closed. */
static void scanEntry(HANDLE token, wchar_t *path, size_t len, const WIN32_FIND_DATAW *found, void *root) {
  DWORD a = found->dwFileAttributes;
  // A link to something in the same tool's folder (Python's python3.exe beside python.exe) is granted where its target
  // is; one that leads out of it would carry the grant there, and is refused. A link to nothing is left as it is.
  if ((a & FILE_ATTRIBUTE_REPARSE_POINT) && NAME_SURROGATE(found->dwReserved0)) {
    wchar_t *target = linkTarget(path);
    int out = target && !within(target, (const wchar_t *)root);
    free(target);
    if (!out) return;
    fact(L"tool", L"%ls", shown((const wchar_t *)root));
    fact(L"path", L"%ls", shown(path));
    refuse(L"tool-link", L"%ls holds a link, %ls, that leads out of it, and the sandbox grants nothing a link leads to", shown((const wchar_t *)root), shown(path));
  }
  if (closed(path)) {
    fact(L"tool", L"%ls", shown((const wchar_t *)root));
    fact(L"folder", L"%ls", shown(path));
    refuse(L"tool-overlap", L"%ls would be opened to the sandbox, and it holds %ls, which must stay closed", shown((const wchar_t *)root), shown(path));
  }
  if (!(a & FILE_ATTRIBUTE_DIRECTORY)) {
    // A file with another name outside the folder (a hard link to a file of a project, say): a grant on it is a grant
    // on that file, wherever it is named.
    wchar_t *other = otherName(path, (const wchar_t *)root);
    if (other) {
      fact(L"tool", L"%ls", shown((const wchar_t *)root));
      fact(L"path", L"%ls", shown(path));
      fact(L"other", L"%ls", shown(other));
      refuse(L"tool-link", L"%ls holds a link, %ls, that is also named %ls, outside it, and the sandbox grants nothing a link leads to", shown((const wchar_t *)root), shown(path), shown(other));
    }
  }
  if (a & FILE_ATTRIBUTE_DIRECTORY) eachEntry(token, path, len, scanEntry, root);
}

typedef struct {
  PSID capability;
  DWORD first;
} GrantWalk;

/**
 * Grant a folder or file to Scholay's capability where the sandbox cannot read it yet, then the same for all under
 * it: the first grant, inherited, covers whatever inherits, and what does not (TeX Live's installer leaves
 * texmf-var and tlpkg so) is granted where it is found. The tree has been scanned for links first.
 */
static void grantItem(HANDLE token, wchar_t *path, size_t len, DWORD attributes, GrantWalk *walk);

static void grantEntry(HANDLE token, wchar_t *path, size_t len, const WIN32_FIND_DATAW *found, void *walk) {
  // A link is not granted itself (setting its access list by name would set its target's): its target, in this
  // folder, is granted where it is.
  if ((found->dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && NAME_SURROGATE(found->dwReserved0)) return;
  grantItem(token, path, len, found->dwFileAttributes, (GrantWalk *)walk);
}

static void grantItem(HANDLE token, wchar_t *path, size_t len, DWORD attributes, GrantWalk *walk) {
  int missing = 0;
  DWORD access = grantedTo(token, path, &missing);
  if (missing) return;
  if ((access & readBits) != readBits) {
    DWORD r = setEntry(path, walk->capability, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, GRANT_ACCESS);
    if (r != ERROR_SUCCESS && walk->first == ERROR_SUCCESS) walk->first = r;
  }
  if (attributes & FILE_ATTRIBUTE_DIRECTORY) eachEntry(token, path, len, grantEntry, walk);
}

/** A tool's folder (in long form) granted to Scholay's capability, after it has been checked to hold no link and nothing closed. Returns the first error, or 0. */
static DWORD grantTool(HANDLE token, const wchar_t *root, PSID capability) {
  wchar_t *path = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  if (!path) return ERROR_OUTOFMEMORY;
  wcsncpy(path, root, LONG_PATH - 1);
  path[LONG_PATH - 1] = 0;
  size_t len = wcslen(path);
  DWORD attributes = GetFileAttributesW(path);
  if (attributes == INVALID_FILE_ATTRIBUTES) {
    free(path);
    return GetLastError();
  }
  if (attributes & FILE_ATTRIBUTE_DIRECTORY) eachEntry(token, path, len, scanEntry, (void *)root);
  GrantWalk walk = {capability, ERROR_SUCCESS};
  grantItem(token, path, len, attributes, &walk);
  free(path);
  return walk.first;
}

/** Every folder above a tool's folder made listable by Scholay's containers: all checked first, then each changed as this account can, or else refused with the command an administrator runs once. */
static void openFoldersAbove(HANDLE token, const wchar_t *root, PSID capability) {
  static wchar_t above[48][ABOVE];
  int n = foldersAbove(root, above, 48);
  for (int k = 0; k < n; k++)
    if (closed(above[k])) {
      fact(L"tool", L"%ls", shown(root));
      fact(L"folder", L"%ls", shown(above[k]));
      refuse(L"inside-closed", L"%ls is installed inside %ls, which must stay closed to the sandbox, and it needs the folders above it listed; install it outside your own folder (TeX Live's default, C:\\texlive, is outside it)", shown(root), shown(above[k]));
    }
  for (int k = 0; k < n; k++) {
    int missing = 0;
    DWORD access = grantedTo(token, above[k], &missing);
    if (missing || (access & listBits) == listBits) continue;
    DWORD r = addFolderOnly(above[k], capability, listBits | SYNCHRONIZE);
    access = grantedTo(token, above[k], &missing);
    if (r != ERROR_SUCCESS || (access & listBits) != listBits) {
      fact(L"folder", L"%ls", shown(above[k]));
      fact(L"error", L"%lu", r);
      fact(L"command", L"%ls allow %ls", forCommand(shown(helperPath)), forCommand(shown(above[k])));
      refuse(L"allow", L"%ls must be listable in the sandbox for the programs under it to find their own files, and this account may not allow it (error %lu). An administrator can allow it once, for that folder alone, with: %ls allow %ls", shown(above[k]), r, forCommand(shown(helperPath)), forCommand(shown(above[k])));
    }
  }
}

/** Take off what this run granted: its container's entries and the low label on each writable folder, and its profile if one was made. */
static void undo(void) {
  for (int i = 0; i < grantedCount; i++) {
    if (package) setEntry(granted[i], package, 0, REVOKE_ACCESS);
    setLabel(granted[i], NULL);
  }
  grantedCount = 0;
  if (profileMade && deleteProfile) deleteProfile(containerName);
  profileMade = 0;
}

/* ---- The command line a program is given: each argument quoted as the C runtime reads it back. ---- */

static size_t quoted(wchar_t *out, const wchar_t *arg) {
  size_t n = 0;
  if (*arg && !wcspbrk(arg, L" \t\n\v\"")) {
    size_t l = wcslen(arg);
    if (out) memcpy(out, arg, l * sizeof(wchar_t));
    return l;
  }
#define PUT(c)            \
  do {                    \
    if (out) out[n] = (c); \
    n++;                  \
  } while (0)
  PUT(L'"');
  for (const wchar_t *p = arg;; p++) {
    size_t slashes = 0;
    while (*p == L'\\') {
      p++;
      slashes++;
    }
    if (!*p) {
      for (size_t i = 0; i < slashes * 2; i++) PUT(L'\\');
      break;
    }
    if (*p == L'"') {
      for (size_t i = 0; i < slashes * 2 + 1; i++) PUT(L'\\');
      PUT(L'"');
    } else {
      for (size_t i = 0; i < slashes; i++) PUT(L'\\');
      PUT(*p);
    }
  }
  PUT(L'"');
#undef PUT
  return n;
}

static wchar_t *commandLine(int argc, wchar_t **argv) {
  size_t size = 1;
  for (int i = 0; i < argc; i++) size += quoted(NULL, argv[i]) + 1;
  wchar_t *line = (wchar_t *)calloc(size, sizeof(wchar_t));
  if (!line) refuse(L"other", L"out of memory");
  size_t n = 0;
  for (int i = 0; i < argc; i++) {
    if (i) line[n++] = L' ';
    n += quoted(line + n, argv[i]);
  }
  line[n] = 0;
  return line;
}

/* ---- check: tried inside the sandbox ---- */

static void tryConnect(const wchar_t *target) {
  char narrow[512];
  WideCharToMultiByte(CP_UTF8, 0, target, -1, narrow, sizeof narrow, NULL, NULL);
  char *colon = strrchr(narrow, ':');
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (!colon) {
    say(out, L"connect %ls refused bad-target\n", target);
    return;
  }
  *colon = 0;
  struct addrinfo hints, *ai = NULL;
  ZeroMemory(&hints, sizeof hints);
  hints.ai_family = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
  int r = getaddrinfo(narrow, colon + 1, &hints, &ai);
  if (r || !ai) {
    say(out, L"connect %ls refused resolve-%d\n", target, r);
    return;
  }
  SOCKET s = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
  if (s == INVALID_SOCKET) {
    say(out, L"connect %ls refused socket-%d\n", target, WSAGetLastError());
    freeaddrinfo(ai);
    return;
  }
  u_long nonblocking = 1;
  ioctlsocket(s, FIONBIO, &nonblocking);
  int c = connect(s, ai->ai_addr, (int)ai->ai_addrlen);
  int e = c == 0 ? 0 : WSAGetLastError();
  if (c != 0 && e == WSAEWOULDBLOCK) {
    fd_set w, x;
    FD_ZERO(&w);
    FD_ZERO(&x);
    FD_SET(s, &w);
    FD_SET(s, &x);
    struct timeval tv = {5, 0};
    int n = select(0, NULL, &w, &x, &tv);
    if (n == 0)
      e = WSAETIMEDOUT;
    else {
      int err = 0, len = sizeof err;
      getsockopt(s, SOL_SOCKET, SO_ERROR, (char *)&err, &len);
      e = FD_ISSET(s, &w) && !err ? 0 : (err ? err : WSAECONNREFUSED);
    }
  }
  if (e == 0)
    say(out, L"connect %ls allowed\n", target);
  else
    say(out, L"connect %ls refused %d\n", target, e);
  closesocket(s);
  freeaddrinfo(ai);
}

static void tryFile(const wchar_t *what, const wchar_t *target) {
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (!wcscmp(what, L"list")) {
    wchar_t pattern[LONG_PATH];
    _snwprintf(pattern, LONG_PATH - 1, L"%ls\\*", target);
    pattern[LONG_PATH - 1] = 0;
    WIN32_FIND_DATAW found;
    HANDLE h = FindFirstFileW(pattern, &found);
    if (h == INVALID_HANDLE_VALUE)
      say(out, L"list %ls refused %lu\n", target, GetLastError());
    else {
      FindClose(h);
      say(out, L"list %ls allowed\n", target);
    }
    return;
  }
  if (!wcscmp(what, L"stat")) {
    WIN32_FILE_ATTRIBUTE_DATA data;
    if (GetFileAttributesExW(target, GetFileExInfoStandard, &data))
      say(out, L"stat %ls allowed\n", target);
    else
      say(out, L"stat %ls refused %lu\n", target, GetLastError());
    return;
  }
  if (!wcscmp(what, L"long")) {
    wchar_t buf[LONG_PATH];
    if (GetLongPathNameW(target, buf, LONG_PATH))
      say(out, L"long %ls allowed\n", target);
    else
      say(out, L"long %ls refused %lu\n", target, GetLastError());
    return;
  }
  int write = !wcscmp(what, L"write");
  HANDLE h = CreateFileW(target, write ? GENERIC_WRITE : GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, write ? CREATE_NEW : OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | (write ? FILE_FLAG_DELETE_ON_CLOSE : 0), NULL);
  if (h == INVALID_HANDLE_VALUE)
    say(out, L"%ls %ls refused %lu\n", what, target, GetLastError());
  else {
    CloseHandle(h);
    say(out, L"%ls %ls allowed\n", what, target);
  }
}

/** A name looked up as a program would: "allowed" where any answer came back (the lookup left the sandbox), else refused with the error. */
static void tryResolve(const wchar_t *name) {
  char narrow[512];
  WideCharToMultiByte(CP_UTF8, 0, name, -1, narrow, sizeof narrow, NULL, NULL);
  struct addrinfo hints, *ai = NULL;
  ZeroMemory(&hints, sizeof hints);
  hints.ai_family = AF_UNSPEC;
  int r = getaddrinfo(narrow, NULL, &hints, &ai);
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  if (r == 0 && ai)
    say(out, L"resolve %ls allowed\n", name);
  else
    say(out, L"resolve %ls refused %d\n", name, r);
  if (ai) freeaddrinfo(ai);
}

static int check(int argc, wchar_t **argv) {
  WSADATA wsa;
  WSAStartup(MAKEWORD(2, 2), &wsa);
  for (int i = 0; i + 1 < argc; i += 2) {
    if (!wcscmp(argv[i], L"--connect"))
      tryConnect(argv[i + 1]);
    else if (!wcscmp(argv[i], L"--resolve"))
      tryResolve(argv[i + 1]);
    else if (!wcscmp(argv[i], L"--read"))
      tryFile(L"read", argv[i + 1]);
    else if (!wcscmp(argv[i], L"--list"))
      tryFile(L"list", argv[i + 1]);
    else if (!wcscmp(argv[i], L"--write"))
      tryFile(L"write", argv[i + 1]);
    else if (!wcscmp(argv[i], L"--stat"))
      tryFile(L"stat", argv[i + 1]);
    else if (!wcscmp(argv[i], L"--long"))
      tryFile(L"long", argv[i + 1]);
  }
  WSACleanup();
  return 0;
}

/* ---- run ---- */

static DWORD WINAPI watchInput(LPVOID job) {
  char buf[256];
  DWORD n = 0;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof buf, &n, NULL) && n) {
  }
  InterlockedExchange(&stopped, 1);
  TerminateJobObject((HANDLE)job, 1);
  return 0;
}

static HANDLE inheritable(HANDLE h) {
  HANDLE copy = NULL;
  if (h && h != INVALID_HANDLE_VALUE && DuplicateHandle(GetCurrentProcess(), h, GetCurrentProcess(), &copy, 0, TRUE, DUPLICATE_SAME_ACCESS)) return copy;
  SECURITY_ATTRIBUTES sa = {sizeof sa, NULL, TRUE};
  copy = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  if (copy == INVALID_HANDLE_VALUE) refuse(L"other", L"the null device could not be opened (error %lu)", GetLastError());
  return copy;
}

static FARPROC api(const wchar_t *dll, const char *name) {
  HMODULE m = LoadLibraryExW(dll, NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
  return m ? GetProcAddress(m, name) : NULL;
}

/**
 * A token to check access with as the program will have it: the token of cmd.exe started suspended in the container as
 * a Less Privileged AppContainer with these capabilities, and ended at once, never having run. (NtCreateLowBoxToken
 * makes no Less Privileged token.) The container must be registered. NULL where it cannot be made.
 */
static HANDLE lessPrivilegedChecker(PSID container, SID_AND_ATTRIBUTES *caps, DWORD count) {
  wchar_t cmd[MAX_PATH + 16];
  UINT n = GetSystemDirectoryW(cmd, MAX_PATH);
  if (!n || n >= MAX_PATH) return NULL;
  wcscat(cmd, L"\\cmd.exe");
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(NULL, 2, 0, &size);
  LPPROC_THREAD_ATTRIBUTE_LIST attributes = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, size);
  if (!attributes) return NULL;
  HANDLE out = NULL;
  if (InitializeProcThreadAttributeList(attributes, 2, 0, &size)) {
    Capabilities sc = {container, caps, count, 0};
    DWORD optOut = ALL_APPLICATION_PACKAGES_OPT_OUT;
    if (UpdateProcThreadAttribute(attributes, 0, ATTRIBUTE_SECURITY_CAPABILITIES, &sc, sizeof sc, NULL, NULL) &&
        UpdateProcThreadAttribute(attributes, 0, ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &optOut, sizeof optOut, NULL, NULL)) {
      STARTUPINFOEXW si;
      ZeroMemory(&si, sizeof si);
      si.StartupInfo.cb = sizeof si;
      si.lpAttributeList = attributes;
      PROCESS_INFORMATION pi;
      ZeroMemory(&pi, sizeof pi);
      wchar_t line[] = L"cmd.exe";
      if (CreateProcessW(cmd, line, NULL, NULL, FALSE, CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, NULL, NULL, &si.StartupInfo, &pi)) {
        HANDLE token = NULL;
        if (OpenProcessToken(pi.hProcess, TOKEN_DUPLICATE | TOKEN_QUERY, &token)) {
          if (!DuplicateTokenEx(token, TOKEN_QUERY | TOKEN_IMPERSONATE, NULL, SecurityIdentification, TokenImpersonation, &out)) out = NULL;
          CloseHandle(token);
        }
        TerminateProcess(pi.hProcess, 1);
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
      }
    }
    DeleteProcThreadAttributeList(attributes);
  }
  HeapFree(GetProcessHeap(), 0, attributes);
  return out;
}

static int run(int argc, wchar_t **argv) {
  const wchar_t *reads[MAX_PATHS], *writes[MAX_PATHS], *denies[MAX_PATHS], *tops[MAX_PATHS];
  int nr = 0, nw = 0, nd = 0, nt = 0;
  int listed[MAX_PATHS];
  unsigned long long memoryMb = 4096;
  DWORD processes = 64;
  int stopOnInput = 0;
  // The refusal file first, so that every refusal, an option's included, is written there.
  for (int k = 0; k + 1 < argc && wcscmp(argv[k], L"--"); k++)
    if (!wcscmp(argv[k], L"--refusal")) refusalFile = argv[k + 1];
  int i = 0;
  for (; i < argc; i++) {
    const wchar_t *a = argv[i];
    if (!wcscmp(a, L"--")) {
      i++;
      break;
    }
    if (!wcscmp(a, L"--stop-on-input")) {
      stopOnInput = 1;
      continue;
    }
    if (i + 1 >= argc) refuse(L"other", L"%ls needs a value", a);
    const wchar_t *v = argv[++i];
    if (!wcscmp(a, L"--refusal"))
      continue;
    else if ((!wcscmp(a, L"--read") || !wcscmp(a, L"--read-listed")) && nr < MAX_PATHS) {
      listed[nr] = !wcscmp(a, L"--read-listed");
      reads[nr++] = longForm(v);
    } else if (!wcscmp(a, L"--write") && nw < MAX_PATHS)
      writes[nw++] = longForm(v);
    else if (!wcscmp(a, L"--deny") && nd < MAX_PATHS)
      denies[nd++] = longForm(v);
    else if (!wcscmp(a, L"--deny-top") && nt < MAX_PATHS)
      tops[nt++] = longForm(v);
    else if (!wcscmp(a, L"--memory"))
      memoryMb = wcstoull(v, NULL, 10);
    else if (!wcscmp(a, L"--processes"))
      processes = (DWORD)wcstoul(v, NULL, 10);
    else
      refuse(L"other", L"unknown option %ls", a);
  }
  if (i >= argc) refuse(L"other", L"no program to run");
  const wchar_t *program = argv[i];
  size_t pl = wcslen(program);
  if (pl > 4 && (!_wcsicmp(program + pl - 4, L".cmd") || !_wcsicmp(program + pl - 4, L".bat")))
    refuse(L"other", L"%ls is a batch file, which needs cmd.exe to read it; give the program itself", program);
  if (memoryMb < 64 || processes < 1) refuse(L"other", L"the limits given are too small");

  DeriveSidFn deriveSid = (DeriveSidFn)api(L"userenv.dll", "DeriveAppContainerSidFromAppContainerName");
  CreateProfileFn createProfile = (CreateProfileFn)api(L"userenv.dll", "CreateAppContainerProfile");
  deleteProfile = (DeleteProfileFn)api(L"userenv.dll", "DeleteAppContainerProfile");
  DeriveCapabilityFn deriveCapability = (DeriveCapabilityFn)api(L"kernelbase.dll", "DeriveCapabilitySidsFromName");
  CreateLowBoxFn createLowBox = (CreateLowBoxFn)api(L"ntdll.dll", "NtCreateLowBoxToken");
  if (!deriveSid || !deriveCapability || !createLowBox)
    refuse(L"old-windows", L"this Windows has no AppContainers with named capabilities (Windows 10, version 1607, or later is needed)");

  // A container of this run's own: what one build is granted, no other build's program holds.
  LARGE_INTEGER tick;
  QueryPerformanceCounter(&tick);
  _snwprintf(containerName, 95, L"scholay.build.%lu.%llx", GetCurrentProcessId(), (unsigned long long)tick.QuadPart);
  containerName[95] = 0;
  if (FAILED(deriveSid(containerName, &package))) refuse(L"other", L"the sandbox's container SID could not be made");
  PSID *groupSids = NULL, *capabilitySids = NULL;
  DWORD groupCount = 0, capabilityCount = 0;
  if (!deriveCapability(toolsCapability, &groupSids, &groupCount, &capabilitySids, &capabilityCount) || capabilityCount < 1)
    refuse(L"other", L"the sandbox's capability SID could not be made (error %lu)", GetLastError());
  PSID *registryGroups = NULL, *registrySids = NULL;
  DWORD registryGroupCount = 0, registryCount = 0;
  if (!deriveCapability(registryCapability, &registryGroups, &registryGroupCount, &registrySids, &registryCount) || registryCount < 1)
    refuse(L"other", L"the sandbox's capability SID could not be made (error %lu)", GetLastError());
  SID_AND_ATTRIBUTES caps[2] = {{capabilitySids[0], SE_GROUP_ENABLED}, {registrySids[0], SE_GROUP_ENABLED}};

  // A token as a full AppContainer's, made to check the closed folders with before anything runs: it is granted what
  // ALL APPLICATION PACKAGES is besides what the program is, so it refuses more, never less.
  HANDLE self = NULL, lowbox = NULL, checker = NULL;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &self)) refuse(L"other", L"the helper's own token could not be read (error %lu)", GetLastError());
  ObjectAttributes oa;
  ZeroMemory(&oa, sizeof oa);
  oa.Length = sizeof oa;
  LONG status = createLowBox(&lowbox, self, TOKEN_ALL_ACCESS, &oa, package, 2, caps, 0, NULL);
  if (status < 0) refuse(L"other", L"an AppContainer token could not be made (status 0x%lx)", (unsigned long)status);
  if (!DuplicateTokenEx(lowbox, TOKEN_QUERY | TOKEN_IMPERSONATE, NULL, SecurityIdentification, TokenImpersonation, &checker))
    refuse(L"other", L"the AppContainer token could not be prepared for checking (error %lu)", GetLastError());

  // Windows wants the container registered as a profile before a process starts in it (without one, process
  // creation answers that a file is not found): it is registered for this run only, with a folder of its own
  // that Windows makes the program's temporary folder, and both go when the program ends.
  if (!createProfile) refuse(L"old-windows", L"this Windows cannot register an AppContainer");
  PSID registered = NULL;
  HRESULT made = createProfile(containerName, containerName, L"Scholay build", caps, 2, &registered);
  if (FAILED(made)) refuse(L"other", L"the sandbox's container could not be registered (0x%lx)", (unsigned long)made);
  profileMade = 1;
  FreeSid(registered);
  // Windows sets the program's TEMP and TMP to the profile's AC\Temp, which registering it does not make.
  GetFolderFn folderOf = (GetFolderFn)api(L"userenv.dll", "GetAppContainerFolderPath");
  LPWSTR sidString = NULL, folder = NULL;
  if (!folderOf || !ConvertSidToStringSidW(package, &sidString) || FAILED(folderOf(sidString, &folder))) refuse(L"other", L"the sandbox's container folder could not be found");
  wchar_t temp[LONG_PATH];
  _snwprintf(temp, LONG_PATH - 1, L"%ls\\Temp", folder);
  temp[LONG_PATH - 1] = 0;
  if (!CreateDirectoryW(temp, NULL) && GetLastError() != ERROR_ALREADY_EXISTS) refuse(L"other", L"the sandbox's temporary folder could not be made (error %lu)", GetLastError());
  CoTaskMemFree(folder);
  // Where the environment names its own LOCALAPPDATA (the engine names one in staging), Windows may build the
  // folder from that instead: it is made there too, inside what the program may write already.
  wchar_t local[LONG_PATH];
  DWORD localLength = GetEnvironmentVariableW(L"LOCALAPPDATA", local, LONG_PATH);
  if (localLength && localLength < LONG_PATH - 200) {
    const wchar_t *parts[] = {L"\\Packages", L"\\", containerName, L"\\AC", L"\\Temp"};
    for (int k = 0; k < 5; k++) {
      wcscat(local, parts[k]);
      if (k != 1) CreateDirectoryW(local, NULL);
    }
  }
  LocalFree(sidString);
  // The token the program will have, as a Less Privileged AppContainer: what it can read and write is checked with it.
  HANDLE restricted = lessPrivilegedChecker(package, caps, 2);
  if (!restricted) refuse(L"other", L"the sandbox's Less Privileged AppContainer could not be made (error %lu)", GetLastError());

  for (int k = 0; k < nt; k++) closedTops[closedTopCount++] = tops[k];
  for (int k = 0; k < nd; k++) closedTrees[closedTreeCount++] = denies[k];
  GetModuleFileNameW(NULL, helperPath, LONG_PATH);
  // Before anything changes: no tool's folder is, holds or lies inside a folder that must stay closed, and none of
  // the folders above a listed one must stay closed.
  for (int k = 0; k < nr; k++) {
    checkToolPlace(reads[k]);
    if (listed[k]) {
      static wchar_t above[48][ABOVE];
      int n = foldersAbove(reads[k], above, 48);
      for (int j = 0; j < n; j++)
        if (closed(above[j])) {
          fact(L"tool", L"%ls", shown(reads[k]));
          fact(L"folder", L"%ls", shown(above[j]));
          refuse(L"inside-closed", L"%ls is installed inside %ls, which must stay closed to the sandbox, and it needs the folders above it listed; install it outside your own folder (TeX Live's default, C:\\texlive, is outside it)", shown(reads[k]), shown(above[j]));
        }
    }
  }
  int missing = 0;
  // Staging: read and write for this run's container, with the low label an AppContainer needs to write.
  for (int k = 0; k < nw; k++) {
    DWORD r = setEntry(writes[k], package, FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | DELETE | FILE_DELETE_CHILD, GRANT_ACCESS);
    if (r != ERROR_SUCCESS) refuse(L"other", L"%ls could not be opened to the sandbox (error %lu)", shown(writes[k]), r);
    granted[grantedCount++] = writes[k];
    r = setLabel(writes[k], L"S:(ML;OICI;NW;;;LW)");
    if (r != ERROR_SUCCESS) refuse(L"other", L"%ls could not be given a low integrity label (error %lu)", shown(writes[k]), r);
    DWORD access = grantedTo(restricted, writes[k], &missing);
    if ((access & (FILE_READ_DATA | FILE_WRITE_DATA)) != (FILE_READ_DATA | FILE_WRITE_DATA))
      refuse(L"other", L"%ls is still not writable in the sandbox (access 0x%lx)", shown(writes[k]), access);
  }
  // The tools' folders: readable through Scholay's capability; granted once where they are not.
  for (int k = 0; k < nr; k++) {
    DWORD access = grantedTo(restricted, reads[k], &missing);
    if (missing) continue;
    if (listed[k]) openFoldersAbove(restricted, reads[k], capabilitySids[0]);
    if ((access & readBits) == readBits) continue;
    DWORD r = grantTool(restricted, reads[k], capabilitySids[0]);
    access = grantedTo(restricted, reads[k], &missing);
    if (r != ERROR_SUCCESS || (access & readBits) != readBits) {
      fact(L"folder", L"%ls", shown(reads[k]));
      fact(L"error", L"%lu", r);
      fact(L"command", L"%ls grant %ls", forCommand(shown(helperPath)), forCommand(shown(reads[k])));
      refuse(L"grant", L"%ls cannot be read in the sandbox, and this account may not grant it (error %lu). An administrator can grant it once with: %ls grant %ls", shown(reads[k]), r, forCommand(shown(helperPath)), forCommand(shown(reads[k])));
    }
  }
  // The project and the person's own folder: nothing of them open to the sandbox, checked after every grant.
  wchar_t *walk = (wchar_t *)malloc(LONG_PATH * sizeof(wchar_t));
  if (!walk) refuse(L"other", L"out of memory");
  for (int k = 0; k < nt; k++) checkOne(checker, tops[k], 1);
  // The folder that holds each closed folder: a program that could empty it, or change its access list or owner,
  // could move the closed folder (into staging, say) or open it.
  for (int k = 0; k < nd; k++) {
    wchar_t *parent = _wcsdup(denies[k]);
    if (!parent) refuse(L"other", L"out of memory");
    size_t l = trimmed(parent);
    while (l > 0 && parent[l - 1] != L'\\') l--;
    if (l > 7) {
      parent[l - 1] = 0;
      int missing = 0;
      DWORD access = grantedTo(checker, parent, &missing);
      DWORD extra = access & (FILE_DELETE_CHILD | WRITE_DAC | WRITE_OWNER | DELETE);
      if (!missing && extra) {
        fact(L"path", L"%ls", shown(parent));
        fact(L"access", L"0x%lx", access);
        refuse(L"open", L"%ls, which holds a folder that must stay closed, would let the sandbox move or change what is in it (access 0x%lx)", shown(parent), access);
      }
    }
    free(parent);
  }
  for (int k = 0; k < nd; k++) {
    wcsncpy(walk, denies[k], LONG_PATH - 1);
    walk[LONG_PATH - 1] = 0;
    DWORD attributes = GetFileAttributesW(walk);
    if (attributes == INVALID_FILE_ATTRIBUTES) {
      DWORD e = GetLastError();
      if (e == ERROR_FILE_NOT_FOUND || e == ERROR_PATH_NOT_FOUND) continue;
      fact(L"path", L"%ls", shown(walk));
      fact(L"error", L"%lu", e);
      refuse(L"unlisted", L"%ls could not be listed to check what is in it (error %lu)", shown(walk), e);
    }
    checkTree(checker, walk, wcslen(walk), attributes, (void *)denies[k]);
  }
  free(walk);

  // The job every process of the program is in.
  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (!job) refuse(L"other", L"a job object could not be made (error %lu)", GetLastError());
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
  ZeroMemory(&limits, sizeof limits);
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  limits.BasicLimitInformation.ActiveProcessLimit = processes;
  limits.JobMemoryLimit = (SIZE_T)(memoryMb << 20);
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits)) refuse(L"other", L"the job's limits could not be set (error %lu)", GetLastError());
  JOBOBJECT_BASIC_UI_RESTRICTIONS ui = {JOB_OBJECT_UILIMIT_DESKTOP | JOB_OBJECT_UILIMIT_DISPLAYSETTINGS | JOB_OBJECT_UILIMIT_EXITWINDOWS | JOB_OBJECT_UILIMIT_GLOBALATOMS | JOB_OBJECT_UILIMIT_HANDLES | JOB_OBJECT_UILIMIT_READCLIPBOARD | JOB_OBJECT_UILIMIT_WRITECLIPBOARD | JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS};
  if (!SetInformationJobObject(job, JobObjectBasicUIRestrictions, &ui, sizeof ui)) refuse(L"other", L"the job's interface limits could not be set (error %lu)", GetLastError());

  // Standard input is the null device; output and errors go where the helper's go. No other handle is inherited.
  HANDLE handles[3] = {inheritable(NULL), inheritable(GetStdHandle(STD_OUTPUT_HANDLE)), inheritable(GetStdHandle(STD_ERROR_HANDLE))};
  SIZE_T size = 0;
  InitializeProcThreadAttributeList(NULL, 3, 0, &size);
  LPPROC_THREAD_ATTRIBUTE_LIST attributes = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, size);
  if (!attributes || !InitializeProcThreadAttributeList(attributes, 3, 0, &size)) refuse(L"other", L"the process attributes could not be made (error %lu)", GetLastError());
  Capabilities capabilities = {package, caps, 2, 0};
  // A Less Privileged AppContainer: not granted what ALL APPLICATION PACKAGES is (the print spooler, which sends to
  // network printers; other brokers; Windows' own folders and keys opened to every app), only what ALL RESTRICTED
  // APPLICATION PACKAGES, its own SID and its capabilities are.
  DWORD optOut = ALL_APPLICATION_PACKAGES_OPT_OUT;
  if (!UpdateProcThreadAttribute(attributes, 0, ATTRIBUTE_SECURITY_CAPABILITIES, &capabilities, sizeof capabilities, NULL, NULL) ||
      !UpdateProcThreadAttribute(attributes, 0, ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &optOut, sizeof optOut, NULL, NULL) ||
      !UpdateProcThreadAttribute(attributes, 0, ATTRIBUTE_HANDLE_LIST, handles, sizeof handles, NULL, NULL))
    refuse(L"other", L"the process attributes could not be set (error %lu)", GetLastError());
  STARTUPINFOEXW si;
  ZeroMemory(&si, sizeof si);
  si.StartupInfo.cb = sizeof si;
  si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdInput = handles[0];
  si.StartupInfo.hStdOutput = handles[1];
  si.StartupInfo.hStdError = handles[2];
  si.lpAttributeList = attributes;
  if (GetFileAttributesW(program) == INVALID_FILE_ATTRIBUTES) refuse(L"other", L"%ls is not there (error %lu)", program, GetLastError());
  wchar_t *line = commandLine(argc - i, argv + i);
  PROCESS_INFORMATION pi;
  ZeroMemory(&pi, sizeof pi);
  DWORD flags = CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT;
  if (!CreateProcessW(program, line, NULL, NULL, TRUE, flags, NULL, NULL, &si.StartupInfo, &pi)) refuse(L"other", L"%ls could not be started in the sandbox (error %lu)", program, GetLastError());
  if (!AssignProcessToJobObject(job, pi.hProcess)) {
    DWORD e = GetLastError();
    TerminateProcess(pi.hProcess, 1);
    refuse(L"other", L"the program could not be put in its job (error %lu)", e);
  }
  if (stopOnInput) {
    HANDLE watcher = CreateThread(NULL, 0, watchInput, job, 0, NULL);
    if (!watcher) {
      TerminateJobObject(job, 1);
      refuse(L"other", L"the stop could not be watched for (error %lu)", GetLastError());
    }
    CloseHandle(watcher);
  }
  ResumeThread(pi.hThread);
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 1;
  GetExitCodeProcess(pi.hProcess, &code);
  // Every process the program left running ends with it, before its folder is closed again.
  TerminateJobObject(job, 1);
  for (int k = 0; k < 200; k++) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof accounting, NULL) || accounting.ActiveProcesses == 0) break;
    Sleep(25);
  }
  undo();
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  CloseHandle(job);
  if (stopped && code == 0) code = 1;
  // 125 is the helper's own refusal: a program that ends with it is not taken for the helper.
  if (code == REFUSED) {
    say(GetStdHandle(STD_ERROR_HANDLE), L"scholay-sandbox: the program ended with %d, which is reported as 1\n", REFUSED);
    code = 1;
  }
  return (int)code;
}

/**
 * Every person's own folder on this machine, from the profile list (accounts of people: S-1-5-21-…, and Azure AD's
 * S-1-12-1-…; not the system's service profiles), added to the folders that must stay closed: an administrator's
 * grant or allow must open none of them.
 */
static void closeProfiles(void) {
  HKEY list;
  if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList", 0, KEY_READ, &list) != ERROR_SUCCESS) return;
  for (DWORD k = 0; closedTopCount < MAX_PATHS; k++) {
    wchar_t sid[256];
    DWORD sidLength = 256;
    if (RegEnumKeyExW(list, k, sid, &sidLength, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
    if (!startsWith(sid, L"S-1-5-21-") && !startsWith(sid, L"S-1-12-1-")) continue;
    wchar_t place[LONG_PATH];
    DWORD size = sizeof place;
    if (RegGetValueW(list, sid, L"ProfileImagePath", RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, NULL, place, &size) != ERROR_SUCCESS) continue;
    closedTops[closedTopCount++] = longForm(place);
  }
  RegCloseKey(list);
}

/** allow: Scholay's containers may list each folder named, that folder alone (run once by an administrator for a folder this account may not change, such as a drive's root). */
static int allow(int argc, wchar_t **argv) {
  DeriveCapabilityFn deriveCapability = (DeriveCapabilityFn)api(L"kernelbase.dll", "DeriveCapabilitySidsFromName");
  PSID *groupSids = NULL, *capabilitySids = NULL;
  DWORD groupCount = 0, capabilityCount = 0;
  if (!deriveCapability || !deriveCapability(toolsCapability, &groupSids, &groupCount, &capabilitySids, &capabilityCount) || capabilityCount < 1) refuse(L"other", L"the sandbox's capability SID could not be made");
  // No person's own folder, nor anything in one, is listed (an administrator who mistypes must not open one).
  closeProfiles();
  wchar_t profile[LONG_PATH];
  DWORD pl = GetEnvironmentVariableW(L"USERPROFILE", profile, LONG_PATH);
  if (pl && pl < LONG_PATH && closedTopCount < MAX_PATHS) closedTops[closedTopCount++] = longForm(profile);
  int failed = 0;
  for (int i = 0; i < argc; i++) {
    wchar_t *folder = longForm(argv[i]);
    for (int j = 0; j < closedTopCount; j++)
      if (within(folder, closedTops[j])) {
        fact(L"tool", L"%ls", shown(folder));
        fact(L"folder", L"%ls", shown(closedTops[j]));
        refuse(L"tool-overlap", L"%ls would be listed in the sandbox, and it is or lies in %ls, which must stay closed", shown(folder), shown(closedTops[j]));
      }
    DWORD r = addFolderOnly(folder, capabilitySids[0], listBits | SYNCHRONIZE);
    if (r == ERROR_SUCCESS)
      say(GetStdHandle(STD_OUTPUT_HANDLE), L"%ls: Scholay's sandbox may list this folder (not what is in its files)\n", shown(folder));
    else {
      say(GetStdHandle(STD_ERROR_HANDLE), L"%ls: not changed (error %lu)\n", shown(folder), r);
      failed = 1;
    }
  }
  return failed;
}

/** grant: a tool's folder made readable by Scholay's containers, as a build would grant it (run once by an administrator for a folder this account may not change). */
static int grant(int argc, wchar_t **argv) {
  DeriveSidFn deriveSid = (DeriveSidFn)api(L"userenv.dll", "DeriveAppContainerSidFromAppContainerName");
  DeriveCapabilityFn deriveCapability = (DeriveCapabilityFn)api(L"kernelbase.dll", "DeriveCapabilitySidsFromName");
  CreateProfileFn createProfile = (CreateProfileFn)api(L"userenv.dll", "CreateAppContainerProfile");
  deleteProfile = (DeleteProfileFn)api(L"userenv.dll", "DeleteAppContainerProfile");
  PSID *groupSids = NULL, *capabilitySids = NULL, *registryGroups = NULL, *registrySids = NULL;
  DWORD groupCount = 0, capabilityCount = 0, registryGroupCount = 0, registryCount = 0;
  if (!deriveSid || !deriveCapability || !createProfile || !deriveCapability(toolsCapability, &groupSids, &groupCount, &capabilitySids, &capabilityCount) || capabilityCount < 1 ||
      !deriveCapability(registryCapability, &registryGroups, &registryGroupCount, &registrySids, &registryCount) || registryCount < 1)
    refuse(L"old-windows", L"this Windows has no AppContainers with named capabilities");
  SID_AND_ATTRIBUTES caps[2] = {{capabilitySids[0], SE_GROUP_ENABLED}, {registrySids[0], SE_GROUP_ENABLED}};
  // What a build's program can read is checked with its own kind of token: a Less Privileged AppContainer of a
  // container registered for this command alone, and removed with it.
  _snwprintf(containerName, 95, L"scholay.grant.%lu", GetCurrentProcessId());
  containerName[95] = 0;
  PSID container = NULL, registered = NULL;
  if (FAILED(deriveSid(containerName, &container))) refuse(L"other", L"the sandbox's container SID could not be made");
  HRESULT made = createProfile(containerName, containerName, L"Scholay grant", caps, 2, &registered);
  if (FAILED(made)) refuse(L"other", L"the sandbox's container could not be registered (0x%lx)", (unsigned long)made);
  profileMade = 1;
  FreeSid(registered);
  HANDLE checker = lessPrivilegedChecker(container, caps, 2);
  if (!checker) refuse(L"other", L"the sandbox's Less Privileged AppContainer could not be made (error %lu)", GetLastError());
  // No person's own folder (the administrator's or another's) is a tool's folder, nor anything directly in one.
  closeProfiles();
  wchar_t profile[LONG_PATH];
  DWORD pl = GetEnvironmentVariableW(L"USERPROFILE", profile, LONG_PATH);
  if (pl && pl < LONG_PATH && closedTopCount < MAX_PATHS) closedTops[closedTopCount++] = longForm(profile);
  int failed = 0;
  for (int i = 0; i < argc; i++) {
    wchar_t *folder = longForm(argv[i]);
    checkToolPlace(folder);
    DWORD r = grantTool(checker, folder, capabilitySids[0]);
    if (r == ERROR_SUCCESS)
      say(GetStdHandle(STD_OUTPUT_HANDLE), L"%ls: Scholay's sandbox may read and run the programs in this folder\n", shown(folder));
    else {
      say(GetStdHandle(STD_ERROR_HANDLE), L"%ls: not changed (error %lu)\n", shown(folder), r);
      failed = 1;
    }
  }
  undo();
  return failed;
}

/**
 * sweep: the AppContainer profiles of runs whose helper was killed before it could remove them (by the engine's
 * fallback kill, or with the engine), removed. A run's profile is named scholay.build.<helper's pid>.<counter>;
 * one whose helper is still running is kept.
 */
static int sweep(void) {
  DeleteProfileFn remove = (DeleteProfileFn)api(L"userenv.dll", "DeleteAppContainerProfile");
  if (!remove) return 0;
  HKEY mappings;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Mappings", 0, KEY_READ, &mappings) != ERROR_SUCCESS) return 0;
  static wchar_t names[256][96];
  int found = 0;
  for (DWORD k = 0; found < 256; k++) {
    wchar_t sid[256];
    DWORD sidLength = 256;
    if (RegEnumKeyExW(mappings, k, sid, &sidLength, NULL, NULL, NULL, NULL) != ERROR_SUCCESS) break;
    wchar_t moniker[96];
    DWORD size = sizeof moniker;
    if (RegGetValueW(mappings, sid, L"Moniker", RRF_RT_REG_SZ, NULL, moniker, &size) != ERROR_SUCCESS) continue;
    if (!startsWith(moniker, L"scholay.build.")) continue;
    DWORD pid = (DWORD)wcstoul(moniker + 14, NULL, 10);
    HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (p) {
      wchar_t image[LONG_PATH];
      DWORD il = LONG_PATH;
      int helper = QueryFullProcessImageNameW(p, 0, image, &il) && il > 19 && !_wcsicmp(image + il - 19, L"scholay-sandbox.exe");
      CloseHandle(p);
      if (helper) continue;
    }
    wcsncpy(names[found], moniker, 95);
    names[found++][95] = 0;
  }
  RegCloseKey(mappings);
  int removed = 0;
  for (int k = 0; k < found; k++)
    if (SUCCEEDED(remove(names[k]))) removed++;
  say(GetStdHandle(STD_OUTPUT_HANDLE), L"swept %d\n", removed);
  return 0;
}

int wmain(int argc, wchar_t **argv) {
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
  if (argc >= 2 && !wcscmp(argv[1], L"allow")) return allow(argc - 2, argv + 2);
  if (argc >= 2 && !wcscmp(argv[1], L"grant")) return grant(argc - 2, argv + 2);
  if (argc >= 2 && !wcscmp(argv[1], L"run")) return run(argc - 2, argv + 2);
  if (argc >= 2 && !wcscmp(argv[1], L"check")) return check(argc - 2, argv + 2);
  if (argc >= 2 && !wcscmp(argv[1], L"sweep")) return sweep();
  if (argc >= 2 && !wcscmp(argv[1], L"version")) {
    say(GetStdHandle(STD_OUTPUT_HANDLE), L"scholay-sandbox %hs\n", VERSION);
    return 0;
  }
  say(GetStdHandle(STD_ERROR_HANDLE), L"usage: scholay-sandbox run [options] -- program [args] | check [tries] | grant folder... | allow folder... | sweep | version\n");
  return 2;
}
