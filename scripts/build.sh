#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=0.2.131

# Use a matching installed CLI, or a verified official Linux AMD64 binary.
if command -v wasm-bindgen >/dev/null && [[ "$(wasm-bindgen --version)" == "wasm-bindgen $version" ]]; then
  bindgen=$(command -v wasm-bindgen)
else
  [[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || {
    echo "Install wasm-bindgen-cli $version (cargo install --locked --version $version wasm-bindgen-cli)." >&2
    exit 1
  }
  tool_dir="$PWD/build/tools/wasm-bindgen-$version-x86_64-unknown-linux-musl"
  bindgen="$tool_dir/wasm-bindgen"
  if [[ ! -x "$bindgen" ]]; then
    mkdir -p build/tools
    archive="wasm-bindgen-$version-x86_64-unknown-linux-musl.tar.gz"
    curl --fail --location --silent --show-error \
      "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$version/$archive" \
      --output "build/tools/$archive"
    (cd build/tools && printf '%s  %s\n' \
      98086fb6ceb07d67906c476c7d1ea86fa1a0c6b8ccf5d1023acdaf7088fec862 "$archive" | sha256sum -c -)
    tar -xzf "build/tools/$archive" -C build/tools
  fi
fi
[[ "$("$bindgen" --version)" == "wasm-bindgen $version" ]]
cargo build --locked --release --target wasm32-unknown-unknown
mkdir -p dist/pkg dist/licenses
cp web/index.html web/style.css web/main.js web/experiment.js web/favicon.svg dist/
cp LICENSE licenses/THIRD_PARTY_NOTICES.txt licenses/COPYRIGHT-library.html dist/licenses/
"$bindgen" --target web --out-dir dist/pkg \
  target/wasm32-unknown-unknown/release/pidstack_playground.wasm
