// SPDX-License-Identifier: Apache-2.0
/**
 * The leaves V8's built-ins call, as `raise-turbofan.ts` declares them, over the heap V8's own
 * shaved setup makes (`atoms/v8/heap-setup.cc`, #1563): C++ for the front end to shave with the
 * built-ins, written for the roots they use, at their slots in the isolate's roots table
 * (`V8_ISOLATE`, `V8_ROOT_INDEX`, from V8's headers).
 *
 * - `yk_v8_root_<name>`: `yk_v8_roots_init(isolate)` reads each from the table, after the setup.
 * - `yk_v8_allocate(size, young)`: an object on the setup's heap, tagged. One generation: young or
 *   not, it is bumped in the regular pages.
 * - The write barrier does nothing (no concurrent marker). The stack check passes: no JavaScript
 *   stack limit is kept, as for an isolate whose limit is 0.
 * - The isolate and V8's root register (its address plus V8's bias).
 */
import { V8_ISOLATE, V8_ROOT_INDEX } from "../v8-layout.js";

export function v8BuiltinLeavesSource(roots: readonly string[]): string {
  const index = V8_ROOT_INDEX as Readonly<Record<string, number>>;
  for (const r of roots)
    if (index[r] === undefined) throw new Error(`v8-builtin-leaves: no root named ${r}`);
  return [
    "// The leaves of V8's built-ins over the shaved heap (v8-builtin-leaves.ts).",
    "#include <stdint.h>",
    "namespace v8::internal {",
    "uintptr_t yk_v8_allocate(int size, bool read_only);",
    "}",
    ...roots.map((r) => `extern "C" uint64_t yk_v8_root_${r} = 0;`),
    'extern "C" void* yk_v8_isolate = 0;',
    'extern "C" uint64_t yk_v8_isolate_root = 0;',
    'extern "C" uint64_t yk_v8_second_result = 0;',
    "static uint64_t yk_v8_js_limit = 0;",
    'extern "C" uint64_t yk_v8_ext_StackGuard_address_of_jslimit = 0;',
    'extern "C" void yk_v8_roots_init(uintptr_t isolate) {',
    `  const uint64_t* table = (const uint64_t*)(isolate + ${V8_ISOLATE.rootsTable});`,
    ...roots.map((r) => `  yk_v8_root_${r} = table[${index[r]}];`),
    "  yk_v8_isolate = (void*)isolate;",
    `  yk_v8_isolate_root = isolate + ${V8_ISOLATE.rootRegisterBias};`,
    "  yk_v8_ext_StackGuard_address_of_jslimit = (uint64_t)&yk_v8_js_limit;",
    "}",
    'extern "C" uint64_t yk_v8_allocate(uint64_t size, uint32_t) {',
    "  return v8::internal::yk_v8_allocate((int)size, false) + 1;",
    "}",
    'extern "C" void yk_v8_write_barrier(uint64_t, uint64_t, uint64_t) {}',
    'extern "C" uint32_t yk_v8_stack_pointer_greater_than(uint64_t) { return 1; }',
    "",
  ].join("\n");
}
