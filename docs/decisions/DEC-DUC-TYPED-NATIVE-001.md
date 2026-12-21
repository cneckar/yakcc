# DEC-DUC-TYPED-NATIVE-001: typed specialization of the native lowering

**Status:** Proposed (lane:native)
**Date:** 2026-11-24
**Issue:** https://github.com/cneckar/yakcc/issues/1369
**Related:** DEC-DUC-NATIVE-RUNTIME-001 (boxed values), DEC-DUC-OPERATIONS-AS-ATOMS-001 (the leaves), #1361 (self-rebuild), #1363 (C's memory)

---

## Context
The native lowering boxes every value (DEC-DUC-NATIVE-RUNTIME-001) and calls the runtime for every operation. That is exact for every value a JavaScript graph computes. It is also too slow for raised C:
- SQLite, libuv, simdutf and the TypeScript compiler have to run at usable speed for the self-rebuild (#1370);
- #1369 asks for raised C within 2× of clang `-O2`.

Raised C has a regular shape (`raise-c.ts`):
- numbers are doubles, and C's integers are numbers kept in range by `| 0`, `>>> 0` and `__ykI32Mul`;
- 64-bit integers are BigInts, wrapped by `__ykU64`/`__ykI64`;
- memory is the leaves `__ykLoad*`/`__ykStore*` over integer addresses;
- local constant tables are arrays of numbers.

## Decision
**Specialize, don't replace.** The boxed lowering stays the definition of what a graph computes. A function is also lowered *typed*: each value that the graph proves to have a machine type keeps it, and every other value stays boxed.

### Types
| Static type | Representation | Proven by |
|---|---|---|
| number | `double` | numeric literals, arithmetic of numbers, `| 0`, `>>> 0`, the numeric leaves |
| boolean | `i1` | comparisons, `!`, boolean literals |
| BigInt within 127 bits | `i128` | a **bit-width analysis**, described below |
| anything else | boxed `i64` | — |

**The bit-width analysis.**
- A BigInt from `__ykU64`, `__ykI64`, `__ykLoad64`, `__ykF64Bits`, or a literal is 64 bits wide (its value's width, for a literal).
- `+` and `-` add one bit; `*` adds the widths; `<<` by a literal `k` adds `k`.
- `&`, `|`, `^`, `>>`, `/` and `%` keep the widest operand's width.
- If a value may exceed 127 bits, or is shifted by a non-literal amount and not then wrapped, it stays boxed. `i128` then computes exactly what the arbitrary-precision BigInt does.

### Exactness at the edges
- **Entry guards.** A typed function checks, on entry, that each typed parameter has its type (a number, a boolean, a BigInt that fits). If one does not, it runs the function's boxed lowering instead. A caller that passes something else (JavaScript allows it) therefore gets the boxed result. No source annotation is trusted.
- **ToInt32 and ToUint32** are inline:
  - when `|x| < 2^63`, `fptosi` to `i64` then truncate, which is exactly ECMA-262's modulo;
  - NaN, the infinities, and larger values take the runtime's slow path.
- **BigInt division by zero, and `__ykNumToBig` of a non-integer,** raise the runtime's RangeError, as the boxed lowering does.
- **`Number(i128)` (`__ykBigToF64`)** is LLVM `sitofp`, round to nearest even, as `Number(bigint)` is.

### Memory
The leaves keep their traps (#1363). A load or store checks two caches inline, then calls the runtime:
- **the runtime's cache**: the region last allocated or found (a new frame's accesses hit it);
- **the site's own cache**: the region this access last hit (a function reading its caller's buffer hits it).

A site's cached region is still that region while the 16 bytes before its bytes hold its base: a free clears them, and a reused block holds its new region's base. A large block's bytes go back to the C library, so freeing one changes an epoch that every site's cache holds as well. A hit is an inline compare and a native `load`/`store` (`align 1`, little-endian). A miss calls the runtime, which finds the region or traps, and both caches take it. Addresses, allocation and the traps are the boxed lowering's own.

**Constant data** (`__ykData` of literal elements) is laid out at its first evaluation, and its address kept at the site: the address depends only on the content. Raise-c lowers a `static const` array whose address is taken to constant data, as C's static storage is, rather than a frame filled on every call.

### Arrays of numbers
A local array whose every use is an indexed read or write of a number, and whose reads flow only into numeric operations, is a stack array of doubles. A read out of range gives NaN, which is `ToNumber(undefined)`: exact, because every consumer is numeric. Any other array stays boxed.

### Calls
- A call to a typed function with typed arguments is a direct call with the typed signature.
- Any other call boxes its arguments and goes through the boxed calling convention.
- A function whose one result is always made by a 64-bit leaf (`__ykU64`, `__ykI64`, `__ykLoad64`, `__ykF64Bits`) also has a `.word` variant that returns the 64 bits themselves (#2025). A direct call to it keeps the result as a typed BigInt. A call that reaches another callee at run time unboxes that callee's BigInt. The function's own entry still returns the boxed BigInt, so a call through a value sees no difference.

### Integer ranges
A number that is known to be an int32 or a uint32 needs no range check before ToInt32. Such numbers come from `| 0`, `>>> 0`, the other bitwise operators, `Math.imul`, typed and memory loads, and a uint32 modulo a positive literal.
- **Loop carries.** A carry is in a range when both its initial value and its next value are. An integer literal counts as in every range it fits. The proof is by induction, so no optimistic assumption is involved.
- **Identities.** `x >>> 0` of a uint32 and `x | 0` of an int32 are the value itself.
- **Remainder.** `%` of two non-negative integers below 2^32 is an integer remainder, NaN when divided by zero.
- **No NaN check.** A `+`, `-` or `*` of bounded magnitude is never NaN, so its double is boxed as it is.
- **Integer addresses.** When a memory address is a sum of non-negative integers, the access only checks the address's region.

**`.int` clones.** In some functions, a number parameter starts a loop carry that is kept in a range. In a function with a loop, a parameter that a memory address is built from qualifies too. That function's `.num` clone checks once that each such parameter is an integer in its range, and not `-0`.
- If they all are, it tail-calls its `.int` clone, which assumes those ranges.
- Otherwise it runs its own body.

So a caller that passes anything else still gets exactly the boxed result.

**Integers' own slots.** A value proven an integer keeps its int64 in a slot of its own beside its box:
- a value in a range;
- an integer literal;
- the result of an integer operation, which is exact below 2^53 and never `-0`.

These integer operations on two such integers run on their int64s:
- `+` and `-`, when the result is bounded;
- `%` of a non-negative integer by a positive literal;
- the bitwise operators, on the low 32 bits;
- the comparisons.

A box made from an int64 that nothing uses is dropped. Loop carries keep their int64s, and integer loads give theirs.

### Results and strings
- **Record results.** Some functions return an object literal of distinct named keys, made only to be returned. Such a function also has a `.rec` variant that writes the values into slots the caller provides. A direct call takes it when the result is used only by reads of those keys, and none of those reads is a method call's callee. No object is made.
- **String builders.** A loop variable that starts as a constant string and that the loop only appends to (`out += x` on every path) is a runtime builder while the loop runs. Appends happen in place, each doing ToPrimitive then ToString as `+` does, and the string is made once when the loop exits.

### Floating point
Compile with `-O2` without fast-math and without FP contraction (`-ffp-contract=off`), so no `fma` changes a result.

## Evidence required
- The #1359 Math and the #1363 musl functions lower typed, and equal the boxed lowering and native C bit for bit.
- Their speed is within 2× of clang `-O2` on the same C.

**So far** (instruction counts, callgrind; results equal clang's):

| shaved C | native | clang -O2 | ratio |
|---|---|---|---|
| V8's `sin` + `exp` (`ieee754.cc`), 200K calls each | 76.4M | 41.6M | 1.84× |
| an FNV-style integer loop (xor, `Math.imul`, rotate, add), 2M iterations | 32.5M | 19.2M | 1.69× |
| an adler32-style loop over a 4096-byte local buffer, 500 passes | 51.8M | 27.9M | 1.86× |

What makes the integer loops fast: each proven integer keeps its int64 beside its box, through operations, loop carries and loads; fast paths are marked likely. What the byte loop still pays for is its memory region check on each load: one unsigned compare of the offset against the region's length less the access's size, the region's base and length carried by the loop.

## Amendment 1: the freestanding lowering of raised C (#2153)

**Date:** 2026-12-16

The native runtime's own C (`yk.c`), raised by yakcc's C front end, cannot be lowered by the boxed
lowering to replace the runtime: each boxed operation calls the runtime, so the result would link
the runtime it is meant to replace. For this, and only for raised C, there is a second lowering,
`emit-llvm-c.ts`, which revises the first alternative below for that case:

- **Every value has a machine type or the function is refused.** Numbers are `double`, booleans
  `i1`, BigInts `i128` under the bit-width analysis above. There are no boxes and no runtime calls;
  a function with a value outside these types is refused, with the reason, and so is every function
  that calls it or takes its address.
- **A BigInt wider than 127 bits keeps its low 128 bits.** That is exact for every use that wraps it
  (`__ykU64`, `__ykI64`, the bitwise operators, `+`, `-`, `*`, a left shift); a use that needs the
  whole value (a compare, a right shift, a division, `Number()`, a result or an argument wider than
  its C kind) refuses the function.
- **Memory is the machine's.** The memory leaves are loads and stores; a constant-size `__ykAlloc`
  is a stack slot, zeroed; `__ykData` is a constant global; `__ykStatic` is the unit's static, laid
  out from its initializer; `__ykFnAddr` is the function's C entry point.
- **Nothing is linked.** No libm, no compiler runtime: `Math.trunc`, `Math.floor`, `ToInt32`, a
  number's `%`, `BigInt()` and `Number()` of any width are written in the module as helpers over
  bits, and BigInt division by more than 64 bits is refused rather than calling `__divti3`.
- **Each function is also its C entry point**, with the calling convention of its raised
  `CSignature`, so the object stands in for the C it was raised from. A unit's own static is the
  module's; a C global of external linkage keeps its C name, so other objects link it.
- **The machine's externals are called, not raised:** the system call is the system module's
  `yk_sys` (`native-system.ts`) at C's ABI; `setjmp` (returning twice), `longjmp`, `yk_switch` and
  `yk_resume` are nolibc.h's assembly at the signatures it declares; `copysign` and
  `__builtin_frame_address(0)` are LLVM's intrinsics. What the object leaves undefined is what the
  program link supplies: those, and the program's own frame table.
- **A call at the C calling convention** is typed by the signature the raise records of its
  callee (`calls`, #2183): a call through a function pointer (`__ykFnAt(p)(..)`, by its place in
  the text) is an indirect call of the C entry point the pointer holds, and an external no atom
  defines is declared at its C types and called, for the program link to supply. Each argument
  is converted as C converts it (a number to a narrow integer by ToInt32 and truncation, a BigInt
  by its low bits), and the result back by its kind. A variadic callee, a method, a record passed
  by value, and a pointer whose type is not known are refused.
- **An address is an integer.** The native runtime's collector is conservative: it finds what is
  live by the words on the stack and in registers that are heap addresses, and a double's bits are
  not its value's. So a number known to be a C pointer lives as an `i64`, its value, and is a
  double only where a use reads it as a number. Known: a frame, constant data, a static, a
  function's address, a parameter or a call's result whose C kind is a pointer (or a record's
  address); an address plus or minus a number, which in raised C is pointer arithmetic by an
  integer; and a variable, join or select every source of which is one (or the null pointer). The
  atoms' own calling convention passes and returns these as `i64`, and two addresses compare as
  integers, so that no double copy made for a call is what stays live. A pointer that raised C
  loads from memory or casts from an integer (`__ykBigToF64(__ykI64(..))`) is not yet known as one:
  the raise does not say which conversions are pointers.
- **An integer is an integer** (#2228, and the calling convention after it). A number the graph
  proves one of C's integers lives as an `i64`, as an address does, and is a double only where a
  use reads it as a number. Proven: a bitwise operation's result, `__ykI32Mul`'s, `__ykBigToU32`'s
  and `__ykBigToI32`'s, a narrow load's; a parameter or a call's result whose C kind is `i8` … `u32`;
  the sum or difference of two such below 2^53 by its bits; and a variable, join, select, sequence
  or loop carry every source of which is one or an integer literal. The set is the greatest closed
  under these rules (every candidate, less those with a source that is neither, until none is taken
  out), so a counter that starts at a literal and steps by one is an integer, and so is a join of
  literals (`return 0` … `return 1`); each rule keeps an integer an integer, so the induction is
  sound. `Infinity` and `NaN` are free identifiers, not literals, and are no source of an integer.
  Their bitwise operations, comparisons, truth
  tests and pointer offsets are integer operations, and a load of one or `BigInt()` of one makes no
  double. The atoms' own calling convention passes and returns an `i8` … `u32` as an `i64`: each
  side converts the value as C converts it to that kind (ToInt32, then the kind's width, sign- or
  zero-extended), which is what C's call means, so a call makes no double of an integer and the
  callee holds its parameter as one (`freestanding-integers.c`). The B17 json program at 20,000
  records runs 1.697G instructions on the shaved runtime with this, from 1.762G after #2234
  (callgrind; the same output).
- **An address stays an address.** A loop's carries are each classed by their own type. The
  address derivation had skipped any loop whose first carry was not a number, so `memcpy`'s
  pointers, counted by a `size_t`, were doubles converted at every access. An address's offset that
  is a 64-bit C integer made a number (`__ykBigToF64`), or such an integer times a positive integer
  literal (an element's size), is taken as that integer, or its product, in 64 bits: C's pointer
  arithmetic, which differs from the number's only past 2^53, where neither sum is an address. And
  an integer times a positive integer literal is an integer: never -0, and exact below 2^53 by its
  bits. The B17 json program at 20,000 records runs 1.476G instructions with these, from 1.653G
  after #2243 (callgrind; the same output).
- **A static is the module's.** The shaved runtime gives a C entry point only to a function
  another object can name: not one of yk.c's statics, unless its address is taken. The entry kept
  a second user on each static, so the optimizer did not inline one called once, as clang does for
  the compiled runtime (`json_key` and `json_number` into `json_value`). B17 json: 1.476G → 1.446G
  instructions (callgrind; the same output).
- **An address less an address is an integer**, C's pointer difference: the `i64` difference of
  the two, which is the numbers' own below 2^53, and `BigInt` of it is that integer with no number
  tested. A **table of integer constants** nothing writes (C's `static const` array of an integer
  kind, raised as a local table of `(16 >>> 0)`s or `((0 - 3) | 0)`s) is constant data of 32-bit
  integers (64-bit where one does not fit), an element read as an integer; an index outside it
  stops the program, as one past a C array's end has no element. From lane:c's analysis of
  `alloc_block` on #2153 (a `(size_t)(p - gc_heap)` and `gc_sizes[c]` made doubles). B17 json:
  1.446G → 1.396G instructions (callgrind; the same output), and `alloc` with `alloc_block` from
  112M to 65M against the compiled runtime's 64M.
- **A 64-bit integer is passed as its `i64`.** A `uint64_t` or `int64_t` parameter or result,
  a BigInt to the atom, is passed and returned as its 64 bits in the atoms' own calling
  convention: the caller truncates (C's conversion of an argument to its parameter's type), the
  callee zero- or sign-extends it by its kind. Passed whole as an `i128`, its high bits were hidden
  from the optimizer, so every comparison and sum of a `size_t` in the callee was 128 bits wide
  (`yk_string_utf8`'s `i < n` a `cmp` and an `sbb` per character). B17 json: 1.396G → 1.301G
  instructions (callgrind; the same output).
- **A 64-bit BigInt is held as its `i64`.** A BigInt the graph proves in a 64-bit kind's range
  (`__ykU64`'s, `__ykI64`'s, a 64-bit load's, a 64-bit parameter's or result's, `BigInt` of an
  integer literal, and a variable, a join, a select or a loop's carry every source of which is one
  of the same kind or a literal in its range: the greatest such set) lives in an `i64` slot and is
  extended by its kind where it is read. A loop counted by a `size_t` then carries a 64-bit phi,
  where the optimizer did not narrow a 128-bit one. B17 json: 1.301G → 1.293G instructions
  (callgrind; the same output).
- **A load's address is a pointer's offset.** A load or store whose address is an address and an
  offset is a `getelementptr i8` of the address's pointer by the offset (no `inbounds`: the same
  wrapping sum), not the pointer made of their sum. The optimizer then knows what memory it reads:
  after the unit's `strlen` is inlined into `key_is` with a literal, each load is of constant data
  at a constant offset, the loop is evaluated and the length is a constant, as clang's `strlen`
  of a literal is (lane:c's analysis of `call_method_key` on #2153). B17 json: 1.293G → 1.223G
  instructions (callgrind; the same output).
- **A quotient of two 32-bit integers is integer division.** C's `/` and `%` of integer kinds of
  32 bits or fewer are raised as JavaScript's of two numbers each made a 32-bit integer (`>>> 0`,
  `| 0`, a parameter of the kind), and the result made one again. ToInt32 of such a quotient or
  remainder is `udiv`/`urem` of their 32 bits where both are unsigned, else `sdiv`/`srem` of
  them extended to 64 bits (so the most negative `int` over -1 does not overflow), not a double's
  quotient and its ToInt32. Exact: below 2^32, a quotient that is not an integer is never within a
  double's rounding of one, so its truncation is the integer quotient; by zero, JavaScript's is
  Infinity or NaN, whose ToInt32 is 0, and so is the lowering's. B17 json: 1.2234G → 1.2219G
  instructions (`json_value`'s count of an object's members; the same output).
- **A result returned from inside a loop is an integer where its returns are.** A `return` in a
  loop is lifted as a carry that starts `undefined` and holds the result once one is returned;
  the lowering makes `undefined` its slot's zero. As a source of an integer, `undefined` counts as
  that zero, which is the same number held as an integer as it is held as a double, so a carry
  whose other sources are integers is one. The function's `int` result is then returned as its
  integer, not as a double and its ToInt32, as in the unit's own `memcmp`, inlined into
  `json_key`, and every search loop that returns what it finds. B17 json: 1.2219G → 1.1392G
  instructions (the same output).
- **A loop a `break` or a `return` leaves ends at the round that sets its flag.** Both are lifted
  as a carried flag, and the loop's condition is the flag's negation and then the rest
  (`!broken && …`, an `&&` that is a select of the rest where the flag is clear and of itself
  where it is set). A round that sets the flag branches from its end to the loop's exit, as the
  head's test would decide reading nothing else, not back to the head to test it. The optimizer
  did not see the flag clear through the round that cleared it, and tested it again, with the
  conditions after it, in every round. B17 json: 1.1392G → 1.0979G instructions (the same
  output).
- **A conditional is a branch to each of its values**, as clang makes C's `?:`, not a `select`.
  The optimizer threads a later test of the value through the branches and makes a `select` of
  what is left; through a `select` it computes every arm. In `yk_string_utf8` an ASCII byte's
  length is 0, so its mask is 0x7F, so the unit is the byte: 13 instructions a byte, as clang's,
  against 26. B17 json: 1.0979G → 1.0837G instructions (the same output).
- **A pointer read from memory is loaded as one**, as clang loads it: a 64-bit load whose value a
  pointer's conversion makes an address is a `load ptr`, and an address that is an address and an
  offset is a `getelementptr` of it in turn, to a depth of four. The optimizer then knows where an
  address came from, and a static whose address is never taken is not where it points:
  `alloc_slow`'s free list keeps `gc_free[c]` in a register while it writes the page's cells.
- **A `uint32_t` counter below a 32-bit bound counts with no mask.** `(c + 1) >>> 0`, as a loop's
  next value for a counter that starts as an unsigned 32-bit value, where the loop's condition holds
  `c < n` for an unsigned 32-bit `n`, is `add nuw` of the counter: `c + 1` is at most 2^32 - 1, and
  the wrap is the identity. The optimizer sees the induction variable and the trip count, as it does
  for clang's `i++`.
- **`a && b` of comparisons is a select, as clang makes it.** Where `b` is a few comparisons,
  sums, shifts and bitwise operations of values already made (none traps or writes), it is
  computed where it is not read and the `&&` is `select a, b, false` (`||`: `select a, true, b`),
  not a branch around `b` and a join. The optimizer folds such a join into a select early, in the
  inverted form (`select (c == 32), false, (c != 9)`) that its chain of compares does not take,
  so `json_ws`'s test of four characters was half a switch and a frozen `and`; of selects it is one
  switch and a bit test, as clang's. Where a join's value is the branch's own condition, the side
  stores the constant it is there (`false` where `a` does not hold), so the next test threads.
- **ToInt32 branches to its slow arm.** `__ykc_toint64` is the conversion where the number is
  below 2^63 and its bits' arithmetic otherwise, as a branch, not both computed and one selected:
  `(int32_t)d`, raised as `d | 0`, costs the conversion alone in `number_to_string`.
- **A uint64_t made a number is `uitofp`.** `__ykBigToF64` of a value held as its `i64` and
  zero-extended (a `uint64_t`, an address) is the hardware's unsigned conversion, which rounds as
  `Number()` of the BigInt does, not the 128-bit integer's conversion in software: `v8p`'s address
  made a number, in `key_hash`'s call of V8's hasher.
- **A local array of addresses or integers is one of words.** A written local array (C's
  `yk_string *pieces[17]`, raised as a table of numbers) every element read of which is an address
  or an integer, as every value put in it is, is `[n x i64]`: an element read is an address, not a
  double made of one at each store and an address made of it at each read. An index known an
  integer (one carried as an `i64`, or a C integer of 64 bits made a number,
  `__ykBigToF64(__ykI64(i))`, whose number is the integer wherever it is below the length) is in
  the table where its `i64` is below the length, unsigned: one compare, no test of its being whole.
- **More 64-bit integers are their `i64`.** `&`, `|` and `^` of two BigInts of one kind (or one
  and a literal in its range), and `>>` by an amount not below zero (a literal, `BigInt(k)` of
  one, or a `uint64_t`), are in that kind's range, so they are held as `i64`s as their operands
  are; an element of a local array of `uint64_t` is one of the kind, and the array is `[n x i64]`.
  fmod's mantissas, `(bx & M) | B` carried by its loop, are then 64-bit integers, not `i128`s.
  `Math.clz32` of an integer counts its low 32 bits, and the count is an integer carried as one.
- **A counter counted down is a select.** A loop's next value `(c - 1) >>> 0` (C's `b-- > 0` of a
  `uint32_t`), with `c` starting as an unsigned 32-bit value (by its kind, or a load of 32 bits or
  fewer) and every next value the difference or the counter, is `c == 0 ? 2^32 - 1 : c - 1`: the
  same number as the mask's, also where the loop leaves with it wrapped, and an induction variable
  the optimizer follows. `alloc_slow`'s free list is threaded with one pointer stepped by the
  block's size, not a multiplication each round.
- **A signed counter stepped toward a bound is an `add nsw`.** A loop's next value `(c - 1) | 0`
  or `(c + 1) | 0` (C's `ex--` or `i++` of an `int`), where `c` is always a signed 32-bit integer
  (by its kind, a literal, a select of such, or a loop value whose start and next values are such)
  and the loop's condition holds `c > d` or `c < d` of a `d` that is one too, never leaves the
  range, so ToInt32 leaves it as it is: it is `add nsw i64 c, ∓1`, as clang's step of an `int` is,
  and the optimizer sees the induction variable rather than a sign extension of the truncated sum.
  fmod's exponent loop is four instructions a round, as the compiled runtime's is. A condition's
  `!== 0` is read with the literal on either side, since the graph orders a comparison's operands.
- **A record returned by value is made in the caller's frame**, as C's temporary: the one block
  the callee does not free (its `ret` kind `rec`) is a slot of the caller's, one for each call,
  passed first. The callee's own frame ends when it returns.
- **Every function is `"no-builtins"`**, as clang's `-ffreestanding` makes it: the unit defines the
  C library's functions, so a copy loop in its own `memcpy` is not turned into a call to `memcpy`.
- **A table of tables** (`[[a, b], [c, d]]`), never written, is one two-dimensional slot;
  `t[s][i]` with `s` outside it stops the program (`undefined[i]` throws a TypeError).

Evidence: on the fixtures `semantics.c`, `memory.c`, `freestanding.c`, `freestanding-sys.c`,
`freestanding-calls.c` and `statics.c`, every lowered function returns what clang's compile of
the same C returns, on sample arguments, and the object leaves undefined only the externals the
fixture's stub defines (`emit-llvm-c.test.ts`). **All of `yk.c`'s 872 raised functions lower**
(`-DYK_NOLIBC -ffreestanding`), with the raise's fixes of #2183 and #2188 (calls' signatures; a
written function-local static as module state; unwinding only in C++), and nolibc.h's
`makecontext` reading MXCSR by `__builtin_ia32_stmxcsr()` instead of an `asm` the raise refuses
(the machine's register, LLVM's `llvm.x86.sse.stmxcsr`). The module compiles with `clang -O2`,
and leaves undefined only what the program link supplies: nolibc.h's assembly (`setjmp`,
`longjmp`, `yk_switch`, `yk_resume`), the system call, the linker's symbols (`__ehdr_start`,
`__init_array_*`), the frame and module tables, and the program's own `main`, its leaf
`yk_leaf_free` and its V8 BigInt entry. Linked in place of the clang-compiled runtime (a prototype,
#2153 step 3, with the raise's gaps stood in for), the native GC, BigInt, async and generator,
buffer, regexp, number and system-call suites pass on it; the GC suite failed until addresses were
integers and records were the caller's (`freestanding-addresses.c` covers both).

**The default** (2026-12-21). B17 on CI (run 50738890681) passes every bar on the shaved runtime:
json 0.88× Node and 4.83× C, http-routing 1.67× and 3.10×, startup 0.10× of Node's, size 9.3 MiB
of Node's 102.2 MiB, against 0.88×, 1.60× and 0.10× on clang's compile with no C library. So it is
the runtime of every build with no C library (`-DYK_NOLIBC`, on x86-64, aarch64, riscv64 and 32-bit
arm Linux). `YAKCC_SHAVED_RUNTIME=0` keeps clang's compile, for B17's comparison. A build with a C
library still compiles `yk.c` with clang: its headers are the C library's, another program's. The
hand-written runtime's sources stay until the change after this one deletes what the shaved
runtime no longer needs from them, with the inventory's ceiling lowered in the same change.

## Alternatives
- **A second, separate typed emitter.** It duplicates the scope, loop and branch lowering, and gives no fallback for values outside its types.
- **Trusting TypeScript annotations.** That is unsound: annotations aren't enforced at run time, and a graph's identity doesn't include them.
- **Fixed 64-bit integers for BigInts.** Wrong for raised C's intermediates: a `u64 × u64` product before `__ykU64` wraps it is 128 bits.
