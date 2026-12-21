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
each; it is for checking that the suite works, and its numbers are not results. `--no-libc` builds
with no C library, on the runtime shaved (#2153); with `YAKCC_SHAVED_RUNTIME=0` in the environment,
on clang's compile of the runtime instead. The results file's name ends `-nolibc-shaved` or `-nolibc`.
Without `--no-libc` the suite builds with the C library (`noLibc: false`), the build the bars were
fixed on, though `yakcc build --native` on Linux links none by default since #2153 Step B.

## Results

### x86-64 Linux, 2026-12-21: the runtime shaved passes every bar (#2153)

CI, `bench-b17-native` run 50738890681, main at 1c42e0a7, the same three builds as on 2026-12-20,
one job each. The jobs ran on three different machines (a Xeon 8370C, 8573C and 6973P), so the
ratios compare across columns and the milliseconds do not. Each figure is the median of 5 runs. The
data is in `results/results-linux-x64-2026-12-21.json`, `-nolibc.json` and `-nolibc-shaved.json`.

| Program | C library, compiled | No C library, compiled | No C library, shaved |
|---|---:|---:|---:|
| integer-math | 508 ms (1.22× Node, 4.73× C) | 482 (1.26×, 4.41×) | 372 (1.24×, 3.90×) |
| json | 1061 (0.89×, 4.67×) | 991 (0.88×, 4.24×) | 823 (0.88×, 4.83×) |
| http-routing | 1407 (1.40×, 2.80×) | 1540 (1.60×, 2.99×) | 1309 (1.67×, 3.10×) |
| contract-id-cli | 80 (0.59×) | 77 (0.58×) | 60 (0.58×) |
| startup | 3.1 ms (0.13×) | 2.4 (0.10×) | 1.9 (0.10×) |

Every bar passes on all three builds: output equals Node's, wall-clock at most 1.67× Node and
4.83× C, peak memory at most 0.68× Node's, startup 0.10× to 0.13×, and size 9.3 MiB of Node's
102.2 MiB. On the shaved runtime, json and http-routing run within 1% and 5% of the compiled one's
ratios to Node; on 2026-12-20 they ran 2.5 and 1.9 times slower. Between the two runs, the
freestanding lowering learned the integer, address and loop forms listed in the roadmap
(callgrind: json 1.762G → 1.063G instructions, against 1.037G for the compiled runtime). With this
run the shaved runtime became the default for every build with no C library.

### x86-64 Linux, 2026-12-20: the runtime shaved (#2153)

One machine, one day, main as of 2026-12-20, three builds of each program: with a C library and
the runtime compiled by clang (the build the bars were fixed on); with no C library (`--no-libc`)
and the runtime compiled; and with no C library and the runtime shaved by yakcc's own C front end
and lowered freestanding (`YAKCC_SHAVED_RUNTIME=1`). Each figure is the median of 5 runs. The data
is in `results/results-linux-x64-2026-12-20.json`, `-nolibc.json` and `-nolibc-shaved.json`.

| Program | Node ms | C library, compiled | No C library, compiled | No C library, shaved |
|---|---:|---:|---:|---:|
| integer-math | 315 to 335 | 460 (1.46×) | 446 (1.34×) | 507 (1.51×) |
| json | 1131 to 1348 | 929 (0.76×) | 1193 (1.06×) | **3530 (2.62×)** |
| http-routing | 948 to 1136 | 1853 (1.95×) | 1945 (1.77×) | **3821 (3.36×)** |
| contract-id-cli | 110 to 114 | 75 (0.67×) | 67 (0.58×) | **232 (2.10×)** |
| startup | 22 to 27 | 4.0 (0.15×) | 2.9 (0.11×) | **12.4 (0.55×)** |

| Bar | C library, compiled | No C library, compiled | No C library, shaved |
|---|---|---|---|
| 0 Output equals Node's | pass | pass | pass |
| 1 Wall-clock ≤ 2× Node | pass | pass | **miss**: json, http-routing, contract-id-cli |
| 2 Wall-clock ≤ 10× C | pass | pass | **miss**: json 15.3× |
| 3 Peak memory ≤ Node's | pass | pass | pass |
| 4 Startup ≤ ¼ of Node's | pass | pass | **miss**: 0.55× |
| 5 Size ≤ 10% of Node's | pass | pass | pass |

The shaved runtime gives Node's output on every program and misses on speed and startup. A
program that is its own arithmetic costs 14% more on it; one that lives in the runtime (allocation,
strings, property access) runs two to three and a half times slower than on clang's compile of the
same C. The shaved runtime stays behind its switch until it passes every bar the compiled one
passes; what closes the gap is the freestanding lowering, not the runtime's source.


### x86-64 Linux, 2026-12-14, after cneckar/yakcc#2112

This is the same machine and Node as the runs below, on main after cneckar/yakcc#2112. Between the two runs: a direct call within a module no longer tests its binding (#2108), small numeric functions get number clones (#2109), a template's pieces are appended with one reservation, each made flat once (#2110, #2112), and a function that calls itself keeps a loop's inline paths (#2111). Each figure is the median of 5 runs. The data is in `results/results-linux-x64-2026-12-14.json`.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped |
|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 499 ms | 393 ms | 112 ms | 1.27 | 4.46 | 37 / 59 MiB | 9.1 MiB |
| json (200,000 records) | 1891 ms | 1020 ms | 239 ms | 1.85 | 7.92 | 343 / 400 MiB | 9.1 MiB |
| http-routing (5,000 routes, 1M lookups) | 1464 ms | 935 ms | 546 ms | 1.57 | 2.68 | 56 / 81 MiB | 9.1 MiB |
| contract-id-cli (500 specs) | 84 ms | 134 ms | – | 0.63 | – | 46 / 73 MiB | 9.4 MiB |

Startup was 3.8 ms native against 23.8 ms for Node (0.16×). The programs are 8.8% of Node's 104.2 MiB (9.0% for contract-id-cli). The one-line program built in 105 s cold and in 0.4 s warm.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Pass**: json 1.85×, http-routing 1.57× |
| 2 ≤ 10× C | **Pass**: json 7.92× is the most |
| 3 Peak memory ≤ Node's | **Pass**: json 343 against 400 MiB |
| 4 Startup ≤ ¼ of Node's | **Pass** (0.16×) |
| 5 Size ≤ 10% of Node's | **Pass**: 9.0% at most |

Every bar passes. http-routing's instructions at 300K lookups went from 3,439M to 2,888M (16% fewer) between the two runs, and the programs are about 0.9 MiB smaller. json, at 1.85×, still has the least margin on bar 1.

### x86-64 Linux, 2026-12-13, after cneckar/yakcc#2106

This is the same machine and Node as the run below, on main after cneckar/yakcc#2106 (an array's `.length` and a Map's `get` on their fast paths, one-byte string builders, templates appended in pieces). Each figure is the median of 5 runs. The data is in `results/results-linux-x64-2026-12-13-after-2106.json`.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped |
|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 480 ms | 377 ms | 108 ms | 1.28 | 4.44 | 38 / 59 MiB | 10.0 MiB |
| json (200,000 records) | 2085 ms | 1103 ms | 240 ms | 1.89 | 8.69 | 343 / 400 MiB | 10.0 MiB |
| http-routing (5,000 routes, 1M lookups) | 1867 ms | 991 ms | 567 ms | 1.88 | 3.29 | 56 / 81 MiB | 10.0 MiB |
| contract-id-cli (500 specs) | 99 ms | 128 ms | – | 0.77 | – | 47 / 75 MiB | 10.3 MiB |

Startup was 5.1 ms native against 25.8 ms for Node (0.20×). The programs are 9.6% of Node's 104.2 MiB. The one-line program built in 112 s cold and in 0.4 s warm.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Pass**: json 1.89×, http-routing 1.88× |
| 2 ≤ 10× C | **Pass**: json 8.69× is the most |
| 3 Peak memory ≤ Node's | **Pass**: json 343 against 400 MiB |
| 4 Startup ≤ ¼ of Node's | **Pass** (0.20×) |
| 5 Size ≤ 10% of Node's | **Pass**, narrowly: 9.6% |

Every bar passes. http-routing's instructions at 300K lookups went from 3,836M to 3,439M (10% fewer) between the two runs. Bars 1 and 5 both still have little margin: json and http-routing sit at about 1.9× and Node's own time varies by about 10% between runs, so a later run can miss bar 1 without a regression.

### x86-64 Linux, 2026-12-13

This is the same machine as 2026-12-03, on main after cneckar/yakcc#2103, running Node 22.23.5. Each figure is the median of 5 runs. The data is in `results/results-linux-x64-2026-12-13.json`.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped |
|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 627 ms | 453 ms | 153 ms | 1.39 | 4.10 | 38 / 59 MiB | 10.0 MiB |
| json (200,000 records) | 2142 ms | 1087 ms | 281 ms | 1.97 | 7.62 | 344 / 401 MiB | 10.0 MiB |
| http-routing (5,000 routes, 1M lookups) | 2175 ms | 954 ms | 595 ms | **2.28** | 3.66 | 56 / 81 MiB | 10.0 MiB |
| contract-id-cli (500 specs) | 137 ms | 159 ms | – | 0.86 | – | 47 / 75 MiB | 10.3 MiB |

Startup was 4.4 ms native against 28.0 ms for Node (0.16×). Node's binary is 104.2 MiB stripped; the programs are 9.6% of it. The one-line program built in 139 s cold and in 0.5 s warm.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Miss**: http-routing 2.28×; json is at 1.97× |
| 2 ≤ 10× C | **Pass**: json 7.62× is the most |
| 3 Peak memory ≤ Node's | **Pass**: json 344 against 401 MiB |
| 4 Startup ≤ ¼ of Node's | **Pass** (0.16×) |
| 5 Size ≤ 10% of Node's | **Pass**, narrowly: 9.6% |

The day's earlier run, 3 runs each on the same build, passed bar 1: http-routing 1.95× and json 1.80×. Node's time for http-routing was 1041 ms in it and 954 ms here, so bar 1 sits inside the run-to-run variance. Both bars close to it, speed and size, are now limited by each other: a lowering change that cut http-routing's instructions 3% added 0.4 to 0.9 MiB and broke bar 5 (#2025).

The changes since 2026-12-03 and their measured effects are on #2025.

### x86-64 Linux, 2026-12-03

The machine was a 4-core Intel Xeon at 2.10 GHz with 16 GiB of memory, and ran Node 22.23.5. Each
figure is the median of 5 runs. The data is in `results/results-linux-x64-2026-12-03.json`. This run
is after #1516's move of JSON.parse's numbers onto V8's `StringToDouble`, shaved (below); the
day's earlier runs, before it and before #1681, are in the repository's history.

| Program | Native | Node | C | ×Node | ×C | Peak memory, native / Node | Size, stripped |
|---|---|---|---|---|---|---|---|
| integer-math (16 MiB) | 2600 ms | 438 ms | 141 ms | **5.94** | **18.44** | 23 / 61 MiB | 4.4 MiB |
| json (200,000 records) | 3053 ms | 1150 ms | 307 ms | **2.66** | 9.95 | **963 / 402 MiB** | 4.4 MiB |
| http-routing (5,000 routes, 1M lookups) | 2199 ms | 1143 ms | 615 ms | 1.92 | 3.58 | 46 / 83 MiB | 4.4 MiB |
| contract-id-cli (500 specs) | 120 ms | 146 ms | – | 0.82 | – | 39 / 78 MiB | 4.7 MiB |

Startup was 2.9 ms native against 30.8 ms for Node (0.09×). Node's binary is 104.2 MiB stripped.

**Build time.** The one-line program built in 61.7 s cold (61.5 s of it the runtime's object: its
atoms lowered and compiled) and in 0.2 s warm. The programs above built in 0.5 to 6 s with the
runtime cached. Before #1681 a cold build took about 16 minutes here and a warm one 10 to 19 s.

| Bar | Verdict |
|---|---|
| 0 Output equals Node's | **Pass**, on every program |
| 1 ≤ 2× Node | **Miss**: integer-math 5.94×, json 2.66× |
| 2 ≤ 10× C | **Miss**: integer-math 18.44× |
| 3 Peak memory ≤ Node's | **Miss**: json 2.40× |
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
  conservative, non-moving collector. #2025 took its peak from 837 MiB to 478 MiB (Node 402): the
  collector runs again after as much as is live is allocated, not twice as much (806 MiB to 585);
  an object's header is 56 bytes, not 128, its rarer parts (a Map's entries, a RegExp's, private
  members, hidden keys, the key index) apart and made when first set; a block's capacity fills its
  size class; JSON.parse makes each object at its size once its members are read; and raised C's
  struct copies in `StringToDouble` (`(…, __ykStore64(a, x), …)`) no longer make a BigInt of each
  64-bit value they drop, 16 million a run (and 9% of its instructions). The rest is the live heap
  itself, about 270 MB at the end.
- **JSON.parse's numbers** (#1516). They are V8's `StringToDouble`, shaved, in place of the
  hand-written C library's exact `strtod`, which is deleted. On the C library's `strtod` json took
  2400 ms and 621 MiB; the first run on V8's took 6.5 s and 1,274 MiB. Raised C's 64-bit integers
  kept as machine integers where only their low 64 bits are read, BigInt arguments passed unboxed
  to a callee's clone, and small C blocks (V8's `Vector` and `DiyFp` temporaries) reused from free
  lists took it to 3053 ms. The rest is the conversion's own work: about 7,500 instructions a number
  against about 300 for glibc's `strtod`, and the BigInts it still makes, which the collector holds
  until a collection.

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
