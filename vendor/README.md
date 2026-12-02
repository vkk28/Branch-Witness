# Vendored Rust/WASM Engines

- `vendor/rxform/` — Pinned to `milkway/rxform` `0.1.5` commit `06a3d46f` + `Section.required` group-bind patch (`470/470` bind parity vs `pyxform 4.5.0` on `WHO_VA_2022_1_1.xlsx` and `WHO_VA_2022_2_0.xlsx`).
- `vendor/rxform-wasm/` — `wasm-bindgen` wrapper compiling patched `rxform` to WebAssembly (`438.2 KB` gzipped).
- `vendor/rxeval/` — Pinned to `milkway/rxeval` `0.1.2` commit `a1a6ffa3` (default `regex` feature).
- `vendor/rxeval-wasm/` — `wasm-bindgen` wrapper compiling `rxeval` to WebAssembly (`430.8 KB` gzipped).
