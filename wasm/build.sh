#!/usr/bin/env bash
# Rebuild the wasm32 math core (AbsentMotion easing.cpp + motion.cpp noise) as a freestanding module.
set -euo pipefail
cd "$(dirname "$0")/.."
CLANG="${CLANG:-/data/android-sdk/ndk/27.0.12077973/toolchains/llvm/prebuilt/linux-x86_64/bin/clang++}"
"$CLANG" --target=wasm32 -O2 -nostdlib -ffreestanding -fno-exceptions -fno-rtti \
  -Wl,--no-entry -Wl,--export=am_ease -Wl,--export=am_simplex2 -Wl,--export=am_noise -Wl,--export=am_wave \
  -Wl,--export=am_unit -Wl,--export=am_mix -Wl,--export=am_displace -Wl,--allow-undefined -Wl,--strip-all \
  -o public/easing.wasm wasm/easing_min.cpp
ls -la public/easing.wasm
