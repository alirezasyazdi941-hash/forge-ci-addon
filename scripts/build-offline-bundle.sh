#!/usr/bin/env bash
# Builds the Forge Offline Installation Bundle (Toolchain Center payload).
# Needs network ONCE (CI runner). The produced zip needs none.
#
# Env:
#   NODE_VERSION  pinned Node.js runtime            (default 22.12.0)
#   TOOLS         npm packages for the toolchain    (default "vite@6 @angular/cli@19")
#   PLATFORMS     Node archive suffixes to include  (default win-x64.zip linux-x64.tar.xz linux-arm64.tar.xz darwin-arm64.tar.gz)
#   OUT           output directory                  (default dist/offline-bundle)
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-22.12.0}"
TOOLS="${TOOLS:-vite@6 @angular/cli@19}"
PLATFORMS="${PLATFORMS:-win-x64.zip linux-x64.tar.xz linux-arm64.tar.xz darwin-arm64.tar.gz}"
OUT="${OUT:-dist/offline-bundle}"
BASE_URL="https://nodejs.org/dist/v${NODE_VERSION}"

log() { printf '==> %s\n' "$*"; }

fetch_runtimes() {
  log "Node ${NODE_VERSION} runtimes (SHA-256 verified)"
  mkdir -p "$OUT/runtime"
  curl -fsSL "$BASE_URL/SHASUMS256.txt" -o "$OUT/runtime/SHASUMS256.txt"
  for suffix in $PLATFORMS; do
    local file="node-v${NODE_VERSION}-${suffix}"
    curl -fsSL "$BASE_URL/$file" -o "$OUT/runtime/$file"
    (cd "$OUT/runtime" && grep -F " $file" SHASUMS256.txt | sha256sum -c -)
  done
}

# npm only caches optional native deps (esbuild, rollup...) for the CURRENT platform,
# so we resolve once per target platform into the same shared cache.
fill_npm_cache() {
  log "npm cache for: $TOOLS"
  mkdir -p "$OUT/toolchain" "$OUT/npm-cache"
  node -e '
    const tools = process.argv.slice(1).map((t) => {
      const i = t.lastIndexOf("@");
      return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [t, "latest"];
    });
    console.log(JSON.stringify({ name: "forge-toolchain", private: true, version: "1.0.0",
      dependencies: Object.fromEntries(tools) }, null, 2));
  ' $TOOLS > "$OUT/toolchain/package.json"
  npm install --prefix "$OUT/toolchain" --cache "$OUT/npm-cache" --ignore-scripts --no-audit --no-fund

  for target in "win32 x64" "linux x64" "linux arm64" "darwin arm64"; do
    read -r os cpu <<<"$target"
    local scratch; scratch="$(mktemp -d)"
    cp "$OUT/toolchain/package.json" "$OUT/toolchain/package-lock.json" "$scratch/"
    npm install --prefix "$scratch" --cache "$OUT/npm-cache" --os="$os" --cpu="$cpu" \
      --ignore-scripts --no-audit --no-fund --force >/dev/null \
      || echo "::warning::native deps for $os-$cpu could not be cached"
    rm -rf "$scratch"
  done
  rm -rf "$OUT/toolchain/node_modules"   # the cache + lockfile are the payload
}

verify_offline_install() {
  log "Verifying a fully offline install"
  local scratch; scratch="$(mktemp -d)"
  cp "$OUT/toolchain/package.json" "$OUT/toolchain/package-lock.json" "$scratch/"
  npm ci --prefix "$scratch" --offline --cache "$OUT/npm-cache" --ignore-scripts --no-audit --no-fund
  rm -rf "$scratch"
}

copy_app() {
  log "Application sources"
  mkdir -p "$OUT/app"
  git archive HEAD -- . ':(exclude).github' ':(exclude)test' ':(exclude)scripts' | tar -x -C "$OUT/app"
}

write_manifest() {
  log "Manifest + checksums"
  node -e '
    const [node, tools, platforms, commit] = process.argv.slice(1);
    console.log(JSON.stringify({ schema: 1, builtAt: new Date().toISOString(), commit, node,
      tools: tools.split(" "), platforms: platforms.split(" ") }, null, 2));
  ' "$NODE_VERSION" "$TOOLS" "$PLATFORMS" "$(git rev-parse HEAD)" > "$OUT/MANIFEST.json"
  (cd "$OUT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
}

package() {
  log "Packaging"
  local dir; dir="$(dirname "$OUT")"
  (cd "$dir" && zip -qr forge-offline-bundle.zip "$(basename "$OUT")")
  (cd "$dir" && sha256sum forge-offline-bundle.zip | tee forge-offline-bundle.zip.sha256)
}

rm -rf "$OUT"; mkdir -p "$OUT"
fetch_runtimes
fill_npm_cache
verify_offline_install
copy_app
write_manifest
package
