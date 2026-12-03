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

The machine was a 4-core Intel Xeon at 2.10 GHz with 16 GiB of memory, and ran Node 22.23.5. Each
figure is the median of 5 runs. The data is in `results/results-linux-x64-2026-12-03.json`. This run
is after #1681, which changed how the runtime's atoms are compiled (below); the first run of the
day, before it, is in the repository's history.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped |
|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 2555 ms | 450 ms | 124 ms | **5.67** | **20.65** | 23 / 61 MiB | 4.3 MiB |
| json (200,000 records) | 2400 ms | 1196 ms | 277 ms | **2.01** | 8.66 | **621 / 403 MiB** | 4.2 MiB |
| http-routing (5,000 routes, 1M lookups) | 2252 ms | 1029 ms | 629 ms | **2.19** | 3.58 | 46 / 83 MiB | 4.2 MiB |
| contract-id-cli (500 specs) | 188 ms | 148 ms | – | 1.27 | – | 41 / 78 MiB | 4.6 MiB |

Startup was 2.8 ms native against 31.3 ms for Node (0.09×). Node's binary is 104.2 MiB stripped.

**Build time.** The one-line program built in 55.0 s cold (54.8 s of it the runtime's object: its
atoms lowered and compiled) and in 0.2 s warm. The programs above built in 0.5 to 6 s with the
runtime cached. Before #1681 a cold build took about 16 minutes here and a warm one 10 to 19 s.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Miss**: integer-math 5.67×, json 2.01×, http-routing 2.19× |
| 2 ≤ 10× C | **Miss**: integer-math 20.65× |
| 3 Peak memory ≤ Node's | **Miss**: json 1.54× |
| 4 Startup ≤ ¼ of Node's | **Pass** (0.09×) |
| 5 Size ≤ 10% of Node's | **Pass**: 4.2 to 4.6 MiB, 4% of Node's |

Wall-clock on this machine varies by up to about 10% between runs: json was 1.87× and http-routing
2.07× in the day's first run, and a paired comparison of the same programs built before and after
#1681 found no difference beyond that.

What the misses come from:

- **Integer arithmetic.** SHA-256 is 32-bit integer work. V8's JIT specializes it to machine
  integers. The native code keeps NaN-boxed values except where the lowering proves a range.
  Typed specialization (#1369) is the lever.
- **Memory on json.** The JSON text, its parse and the walk's values are held at once under the
  conservative, non-moving collector.

Size was a miss (about 33 MiB) until #1681: small number clones were forced inline into their
callers, and through each other, which made the runtime's atoms 57 MB of object code. They are
now a hint to the optimizer, and the atoms are 7 MB.

### AArch64 Linux, under QEMU, 2026-12-03

Cross-built on the same machine and run under `qemu-aarch64`. The data is in
`results/results-aarch64-linux-2026-12-03.json`.

- Every program's output equals Node's (bar 0, **pass**).
- The executables are 3.4 to 3.7 MiB stripped, 3.5% of Node's x86-64 binary (bar 5, **pass**). The
  hand-written runtime is 21–23% of each.
- Speed is not measured under emulation.
- The one-line program built in 56.7 s cold and 0.3 s warm.

Before #1681 the executables were 21.6 to 22.0 MiB (a miss), and the hand-written runtime 3.4% of
each.

## Bar changes

None.
