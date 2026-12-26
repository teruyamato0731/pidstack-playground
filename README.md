<h1 align="center">pidstack-playground</h1>

<p align="center">
  Interactive PID control in your browser, powered by Rust and WebAssembly.
</p>

<p align="center">
  <a href="https://github.com/teruyamato0731/pidstack-playground/actions/workflows/ci.yml"><img src="https://github.com/teruyamato0731/pidstack-playground/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-67ac09.svg" alt="MIT"></a>
  <a href="https://crates.io/crates/pidstack/0.1.0"><img src="https://img.shields.io/badge/pidstack-0.1.0-orange" alt="pidstack 0.1.0"></a>
</p>

## Features

- Real [pidstack-rs](https://github.com/teruyamato0731/pidstack-rs) Controller running in WebAssembly.
- First-order lag and second-order oscillator plants; configurable static gain, time constant or natural frequency and damping ratio.
- Adjustable PID gains, derivative filter, anti-windup, command amplitude and asymmetric slew limits, and disturbance.
- Direct goal steps or the real pidstack trapezoidal/triangular motion profiler, with velocity and acceleration limits and separate reference motion plots.
- Optional nominal-model feedforward using the actual pidstack Controller, including reference velocity and acceleration in profiled mode, with optional independent nominal parameters to explore model error.
- Immediate step-response and command plots with tracking RMSE, final error, overshoot and saturation metrics, synchronized sample inspection, and P/PI/PID gain presets.
- Pin a run to overlay its output and command against the current settings, inspect paired samples, and compare tracking RMSE.
- Responsive control workspace with system, light and dark themes.
- Static HTML, CSS and JavaScript; no frontend framework or backend service.

The plants have adjustable positive static gain G (default 1):

- First-order lag: `τẏ + y = G(u + d)`.
- Second-order oscillator (mass–spring–damper normalized by its stiffness): `ÿ + 2ζωₙẏ + ωₙ²y = ωₙ²G(u + d)`, where ωₙ is the natural angular frequency and ζ is the damping ratio (0 = undamped, 1 = critically damped).

The controller updates every 20 ms. Both plants use an analytic zero-order-hold state transition, including underdamped, critically damped and overdamped second-order dynamics. The direct reference steps at the start; profiled mode starts from zero position and velocity, and uses the reference sample advanced by the Controller at each update for the following held-command interval. The final row repeats the last applied reference and command without advancing again. Profile velocity and acceleration are shown only in profiled mode; they are not derivatives of the direct step. The input disturbance begins at 5 s of a 10 s run. Each settings change recomputes the same simulation from zero initial state. This is an educational model, not a physical controller or safety guarantee.

With model-based feedforward enabled, the direct step uses only the static term `uFF = r / Ĝ`. Profiled mode uses the nominal continuous-time inverse of the selected plant: `uFF = (r + τ̂ṙ) / Ĝ` (first order) or `uFF = (r + (2ζ̂/ω̂ₙ)ṙ + r̈/ω̂ₙ²) / Ĝ` (second order). By default the nominal parameters (hats) match the actual plant. Enable **Use separate FF model** to set the nominal static gain and, in profiled mode, the nominal dynamic coefficients independently; they start at the original default values, not the current plant values. The actual plant and its disturbance remain unchanged when only nominal values are edited. The raw FF curve is before the total PID + FF amplitude and optional slew limits. Feedback remains active and rejects disturbances; sampling, saturation and model mismatch prevent a guarantee of perfect tracking. For a simple experiment, select the first-order step, set plant gain to 0.5, enable FF with a separate nominal gain of 1, and set all PID gains to zero. The output approaches half of the target. Try PI feedback and an input disturbance to see how feedback compensates for the mismatch. Tracking RMSE compares the applied reference with measured output at the 500 control instants (not the final duplicate-reference row).

With output slew enabled, the actual Rust Controller limits the total command by separate nonnegative rise and fall magnitudes per second, together with the amplitude limits and anti-windup. The previous command starts at zero. The extra command-rate plot and sample inspector show the signed finite difference of the adopted command, including the first update relative to zero. The final sample repeats the last interval rate rather than inventing another controller update. Zero rates hold the command in that direction.

Use **Pin current run** to keep an in-memory copy of the current valid response and command. Changing settings overlays the new run without recomputing the pinned data. The pinned settings and sample values remain available; RMSE differences are shown only for the same reference, actual plant and input disturbance. The current command bounds are displayed, not the pinned bounds. Pin again to replace it; **Clear**, **Reset all**, or a page reload removes the pinned run.

## Run locally

Install [mise](https://mise.jdx.dev/) and Python 3. Mise reads `rust-toolchain.toml` for the pinned Rust 1.95.0 toolchain, Wasm target, rustfmt and Clippy. On Linux AMD64/WSL the build script fetches a SHA256-verified official wasm-bindgen CLI when necessary; on other supported Rust platforms install the matching CLI with `cargo install wasm-bindgen-cli --version 0.2.131 --locked`. The shell script requires Bash.

```sh
mise trust
mise install
mise run dev
```

Open <http://127.0.0.1:8000>.

Without mise, install [rustup](https://rustup.rs/) and Python 3, then:

```sh
bash scripts/build.sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

The first build downloads the pinned toolchain and Cargo dependencies. No network connection is required by the application after it is built.

## Development

```sh
cargo test --locked
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
bash scripts/build.sh
npm test
npm ci
npm run test:browser  # Requires installed Google Chrome
```

Node.js and playwright-core are used only for tests. The static app imports the generated Wasm directly. The Rust tests check the plant solver and boundary conditions, the Node test runs the actual Wasm, and the browser test checks interaction and responsive layout.

This first development stage is for local preview; GitHub Pages publication and its distribution notices are future steps.

## License

[MIT](LICENSE).
