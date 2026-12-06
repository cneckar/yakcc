# Third-party notices

Yakcc's own code is under the [Apache License 2.0](LICENSE). Atom content contributed to a
registry is dedicated to the public domain under [The Unlicense](LICENSE-ATOMS).

Neither covers what this file lists: source code from other projects that is kept in this
repository so that it can be shaved, and the atoms produced by shaving it. Those remain under their
own licenses. A file generated from one of these sources is a derived work of it: it carries the
upstream license, whatever the header of the generator that wrote it says.

## Vendored sources

Kept unmodified, with each project's license file beside it.

| Path | Project | License | License file |
|---|---|---|---|
| `packages/duc/vendor/v8/` | V8 12.4 (`src/base`, bigint, numbers, heap setup, Torque and TurboFan graphs) | BSD-3-Clause, with third-party parts as its license lists | `packages/duc/vendor/v8/LICENSE` |
| `packages/duc/vendor/node/` | Node.js v22.23.5 (`src`) and its dependencies below | MIT, with each dependency's own | `packages/duc/vendor/node/LICENSE` |
| `packages/duc/vendor/node/deps/icu-small/` | ICU | Unicode License v3 | in that directory |
| `packages/duc/vendor/node/deps/{nbytes,llhttp,brotli,simdutf,simdjson,ada,cares,nghttp2,uv,uvwasi,histogram,zstd,ncrypto}/` | As named | MIT, or MIT with Apache-2.0 (ada), or BSD-3-Clause (zstd), each as its own license file says | in each directory |
| `packages/duc/vendor/node/deps/openssl/` | OpenSSL | Apache-2.0 | in that directory |
| `packages/duc/vendor/node/deps/zlib/` | Chromium's zlib | zlib | `deps/zlib/LICENSE` |
| `packages/duc/vendor/node/deps/sqlite/` | SQLite | Public domain | |
| `packages/duc/vendor/musl/` | musl 1.2.5 | MIT, with parts under BSD and public domain as its `COPYRIGHT` lists | `packages/duc/vendor/musl/COPYRIGHT` |
| `packages/duc/vendor/core-math/` | CORE-MATH | MIT | `packages/duc/vendor/core-math/LICENSE` |
| `packages/duc/vendor/quickjs/` | QuickJS | MIT | `packages/duc/vendor/quickjs/LICENSE` |
| `packages/duc/vendor/zlib/` | zlib 1.3.1 | zlib | `packages/duc/vendor/zlib/LICENSE` |
| `packages/duc/vendor/ada/` | ada 2.9.2 | MIT or Apache-2.0 | `LICENSE-MIT`, `LICENSE-APACHE` there |
| `packages/duc/vendor/sqlite-vec/` | sqlite-vec 0.1.9 | MIT or Apache-2.0 | `LICENSE-MIT`, `LICENSE-APACHE` there |
| `packages/node-platform/vendor/` | Node.js v22.23.5 (`lib`) | MIT | Node's license, above |
| `packages/shave/src/__fixtures__/module-graph/` | npm packages used as shaving fixtures | Each package's own | each package's `LICENSE` and `PROVENANCE.md` |

Each vendored tree's `README.md` or `README.yakcc.md` gives the exact version and what was taken.

## Atoms generated from those sources

Committed under `packages/duc/src/atoms/`. Each file's header names the generator and the sources
it was shaved from.

| Files | Shaved from | Carries |
|---|---|---|
| `math*.ts` | CORE-MATH's binary64 functions; QuickJS's `js_pow`; musl's `src/math` | MIT (CORE-MATH, QuickJS, musl) |
| `libc*.ts` | musl | musl's license |
| `icu-case*.ts` | ICU's case mapping | Unicode License v3 |
| `v8-bigint*.ts`, `v8-numbers*.ts`, `v8-heap-setup*.ts`, `v8-torque*.ts`, `v8/` | V8 | BSD-3-Clause |

These files have an `Apache-2.0` SPDX line because the tool that writes them is Apache-2.0. The
content they hold is governed by the upstream license in the table.

## In a registry

An atom shaved from someone else's code is not made public domain by being stored or shared.
`LICENSE-ATOMS` dedicates what a contributor is free to dedicate: atoms they wrote, or wrote with a
model. An atom shaved from a third-party source keeps that source's license, and the registry
records where it came from (the source package, file and offset on every block) so that the
license can be found.

## Examples adapted from other projects

`examples/v0.7-mri-demo/src/argv-parser.ts` and `examples/v1-federation-demo/src/argv-parser.ts`
are adapted from [mri](https://github.com/lukeed/mri) (MIT, © Luke Edwards) and keep that notice.
