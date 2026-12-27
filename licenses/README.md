# Distribution notices

The WebAssembly application distributes the project's MIT license and the
notices in this directory under `dist/licenses/`. The Node packages are
test-only and are not shipped to browsers.

- `THIRD_PARTY_NOTICES.txt`: exact license texts from all 13 registry crates in
  Cargo.lock (archives verified against the lockfile SHA-256), plus matching
  wasm-bindgen-cli and wasm-bindgen-cli-support 0.2.131 sources (verified against
  crates.io index checksums) for generated glue. Identical notices are grouped;
  additional source-file copyright notices are retained. The Rust 1.95.0
  toolchain root notices are appended.
- `COPYRIGHT-library.html`: unmodified standard-library copyright report from
  the official Rust 1.95.0 compiler archive. Archive SHA-256
  `8426a3d170a5879f5682f5fbdd024a1779b3951e7baba685af2d6dc32a6dfc15`;
  report SHA-256
  `90567e2718bf7fd65a71a3a43c5596488e80e5f51ed02bfea6fec54458b5f3d1`.
  Source: https://static.rust-lang.org/dist/rustc-1.95.0-x86_64-unknown-linux-gnu.tar.xz.

Review and regenerate these notices when the Cargo.lock, toolchain or bindgen
version changes. CI verifies the lockfile, toolchain file and notice checksums in
`SHA256SUMS` so a dependency update cannot silently reuse stale notices. The collection is conservative, not a claim that all build-time
dependencies are linked into the Wasm.
