# B17: native emission

**Issue:** [#1660](https://github.com/cneckar/yakcc/issues/1660). **Goal:** 5, sound foundations.

## The claim

A program built natively by yakcc (`buildProgram`, as `yakcc build --native` does) gives exactly
Node's output. Against Node running the same source, it is:

- fast enough,
- small,
- quick to start,
- light on memory.

Against a hand-written C program doing the same work, it is within a stated factor.

## The bars

These were fixed on 2026-12-03, before the first run. Any later change is recorded below with its
reason.

| # | Measure | Bar |
|---|---|---|
| 0 | Output | The native program's stdout and exit status equal Node's on every program. This is a gate: a program that fails it has no other numbers. |
| 1 | Wall-clock, median of 5 | ≤ 2× Node, on each workload |
| 2 | Wall-clock against hand-written C | ≤ 10× C, on each workload that has one |
| 3 | Peak memory (max RSS) | ≤ Node's, on each program |
| 4 | Startup (a program that prints one line, median of 20) | ≤ ¼ of Node's |
| 5 | Executable size, stripped | ≤ 10% of Node's stripped binary |
| 6 | Build time | Reported, no bar. Node needs no build; C's compile time is shown beside it. |

## Programs

All programs are in `programs/`. Each one prints its result, which is checked against Node's.

| Program | Work | Hand-written C |
|---|---|---|
| `integer-math` | SHA-256 over a buffer from xorshift32 (B1 slice 1's workload) | `baselines/integer-math.c` |
| `json` | A generated JSON text parsed, then its numeric leaves summed depth-first (B1 slice 2's workload) | `baselines/json.c` |
| `http-routing` | A route trie with parameters built, then looked up (B1 slice 3's workload) | `baselines/http-routing.c` |
| `contract-id-cli` | yakcc's own contract-id command over 40 specs: `@yakcc/contracts` and `@noble/hashes` from source | none |
| `typescript` | TypeScript's `transpileModule` over this repository's `program.ts`. Opt-in with `--typescript`: its build takes about 16 minutes. | none |
| `hello` | One line printed: the startup measure | none |

Each workload generates its own input from a fixed seed. No corpus file is read, so the three
sides do the same work, I/O included.

## What else is recorded

**Runtime and atoms.** Each executable's bytes are split into two parts:

- functions and data defined by the hand-written runtime (`packages/duc/runtime/yk.c` and
  `nolibc.h`);
- everything else the build put there: the program's atoms and the runtime atoms.

`#1516`'s progress (the runtime replaced by atoms) shows up as the first number falling.

**Build time** (#1681). The one-line program is built twice before the others: cold, with an empty
cache as on a new machine (the runtime's atoms compiled), then warm. Each build's time is split into
lift, lower, compile (the program's object), runtime (the runtime's object) and link.

**Other targets.** With `--target aarch64-linux`, the programs are built for AArch64 and run under
QEMU. Correctness and size are recorded. Speed is not: emulated time measures QEMU.

## Running

```bash
pnpm build && node bench/B17-native/run.mjs [--typescript] [--target aarch64-linux] [--quick]
```

This needs `llc`, `clang` and `cc` on the `PATH`. Results go to `tmp/B17-native/<target>/` and, with
`--commit`, to `results/results-<platform>-<date>.json`. `--quick` uses small inputs and one run
each; it is for checking that the suite works, and its numbers are not results.

## Results

### x86-64 Linux, 2026-12-03

The machine was a 4-core Intel Xeon at 2.10 GHz with 16 GiB of memory, and ran Node 22.23.5. Each figure is the median of
5 runs. The data is in `results/results-linux-x64-2026-12-03.json`.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped | Build |
|---|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 2214 ms | 428 ms | 127 ms | **5.17** | **17.4** | 23 / 61 MiB | 33.0 MiB | 11.4 s |
| json (200,000 records) | 2348 ms | 1255 ms | 276 ms | 1.87 | 8.5 | **621 / 403 MiB** | 32.9 MiB | 11.3 s |
| http-routing (5,000 routes, 1M lookups) | 2226 ms | 1074 ms | 619 ms | **2.07** | 3.6 | 46 / 83 MiB | 32.9 MiB | 10.2 s |
| contract-id-cli (500 specs) | 189 ms | 137 ms | – | 1.38 | – | 41 / 78 MiB | 33.4 MiB | 18.8 s |

Startup was 2.2 ms native against 28.9 ms for Node (0.08×). Node's binary is 104.2 MiB stripped.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Miss**: integer-math 5.17×, http-routing 2.07× |
| 2 ≤ 10× C | **Miss**: integer-math 17.4× |
| 3 Peak memory ≤ Node's | **Miss**: json 1.54× |
| 4 Startup ≤ ¼ of Node's | **Pass** (0.08×) |
| 5 Size ≤ 10% of Node's | **Miss**: about 33 MiB, which is 32% of Node's |

What the misses come from:

- **Integer arithmetic.** SHA-256 is 32-bit integer work. V8's JIT specializes it to machine
  integers. The native code keeps NaN-boxed values except where the lowering proves a range.
  Typed specialization (#1369) is the lever.
- **Size.** 97.7% of each executable is the runtime's atoms: V8's number and BigInt conversions,
  shaved, with their `.num`, `.int` and generated clones. Every program links all of them, because
  module initialization reaches every one. The hand-written runtime is 0.75 MiB (2.3%).
- **Memory on json.** The JSON text, its parse and the walk's values are held at once under the
  conservative, non-moving collector.

### AArch64 Linux, under QEMU, 2026-12-03

Cross-built on the same machine and run under `qemu-aarch64`. The data is in
`results/results-aarch64-linux-2026-12-03.json`.

- Every program's output equals Node's (bar 0, **pass**).
- The executables are 21.6 to 22.0 MiB stripped, 21% of Node's x86-64 binary (bar 5, **miss**). The
  hand-written runtime is 3.4% of each.
- Speed is not measured under emulation.

Builds took 10 to 19 s with the runtime cached. After a change to the runtime, the first build
compiled its atoms once, in about 16 minutes on this machine. #1681 brought that to under a minute
(below).

## Bar changes

None.
