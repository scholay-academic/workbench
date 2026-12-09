#!/bin/sh
# Builds scholay-sandbox.exe from scholay-sandbox.c with MinGW-w64 on Ubuntu 24.04 (gcc-mingw-w64-x86-64-win32
# 13.2.0-6ubuntu1+26.1, binutils-mingw-w64-x86-64 2.41.90.20240122-1ubuntu1+11.4, mingw-w64-x86-64-dev 11.0.1-3build1;
# CI installs exactly these), byte for byte the same each time: no time stamp in the file, no path of
# the machine it was built on, no symbols. CI builds it again and compares it with the committed file and
# with the SHA-256 the engine checks before each use (packages/core/platform.ts, windowsSandboxSha256).
#   sh packaging/windows-sandbox/build.sh [output]
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/scholay-sandbox.exe}
cd "$here"
x86_64-w64-mingw32-gcc -std=c11 -O2 -Wall -Wextra -Wno-unused-parameter -Wno-cast-function-type \
  -municode -D_WIN32_WINNT=0x0A00 -DWINVER=0x0A00 \
  -ffile-prefix-map="$here"=. -fno-ident \
  -o "$out" scholay-sandbox.c \
  -static -s -Wl,--no-insert-timestamp -Wl,--build-id=none \
  -ladvapi32 -lws2_32 -lole32
sha256sum "$out"
