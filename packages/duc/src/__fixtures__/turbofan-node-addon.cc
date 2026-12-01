// SPDX-License-Identifier: Apache-2.0
// Test scaffolding for raise-turbofan-node.test.ts (#1366): V8's built-ins, as raise-turbofan.ts
// writes them, run inside Node on Node's own heap. Node v22 builds V8 without pointer compression or
// the sandbox, so a tagged value is the address Node's handles hold. The leaves are Node's own:
// - roots, read from the isolate's roots table by name (RootsTable::root_names_, which Node exports);
// - V8's runtime functions, called by their exported symbols;
// - allocation, through Runtime_AllocateInOldGeneration: a scavenge (which moves young objects, the
//   arguments among them, under the C code's raw pointers) is not started by it, and the test runs
//   a full collection before each call, so none is due.
// A built-in the set does not raise (the JavaScript call trampoline) or a C function aborts, so a
// case that reaches one fails loudly. Not an atom.
//
// The test writes builtins.cc (raise-turbofan.ts's output) and leaves.inc (the leaves it names)
// next to this file. call(name, target, receiver, ...args) runs a built-in with V8's JavaScript
// frame (the receiver and arguments above the frame pointer) and returns its result as a number.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <node_api.h>
#include "v8-internal.h"
static uint64_t dummy_slot = 0;
static void* sym(const char* name) {
  void* p = dlsym(RTLD_DEFAULT, name);
  if (!p) { fprintf(stderr, "no symbol %s\n", name); abort(); }
  return p;
}
#include "builtins.cc"
#include "leaves.inc"
extern "C" void* yk_v8_isolate = 0;
extern "C" uint64_t yk_v8_isolate_root = 0;
extern "C" uint64_t yk_v8_second_result = 0;
static uint64_t allocate_old(int n, uint64_t* a, void* i) {
  static auto fn = (uint64_t (*)(int, uint64_t*, void*))sym("_ZN2v88internal31Runtime_AllocateInOldGenerationEiPmPNS0_7IsolateE");
  return fn(n, a, i);
}
extern "C" uint64_t yk_v8_allocate(uint64_t size, uint32_t) {
  // RuntimeArguments: the first argument (the size, a Smi) at the pointer, the next (flags) below.
  uint64_t a[2] = {0, size << 32};
  return allocate_old(2, &a[1], yk_v8_isolate);
}
extern "C" void yk_v8_write_barrier(uint64_t, uint64_t, uint64_t) {}
extern "C" uint32_t yk_v8_stack_pointer_greater_than(uint64_t) { return 1; }

static void init_leaves() {
  void* isolate = ((void* (*)())sym("_ZN2v87Isolate10GetCurrentEv"))();
  yk_v8_isolate = isolate;
  yk_v8_ext_isolate = (uint64_t)isolate;
  const char* const* names = (const char* const*)sym("_ZN2v88internal10RootsTable11root_names_E");
  size_t n = sizeof(ROOT_NAMES) / sizeof(ROOT_NAMES[0]);
  size_t found = 0;
  for (int i = 0; i < 2000 && found < n; i++) {
    const char* nm = names[i];
    if (nm == nullptr) break;
    for (size_t k = 0; k < n; k++)
      if (strcmp(nm, ROOT_NAMES[k]) == 0) {
        *ROOT_SLOTS[k] = *(uint64_t*)((char*)isolate + v8::internal::Internals::kIsolateRootsOffset + 8 * i);
        found++;
      }
  }
  if (found != n) { fprintf(stderr, "roots found %zu of %zu\n", found, n); abort(); }
}

typedef uint64_t (*Builtin)(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
static napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 8; napi_value argv[8];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  char name[64]; size_t len;
  napi_get_value_string_utf8(env, argv[0], name, sizeof name, &len);
  auto tagged = [](napi_value v) { return *(uint64_t*)v; };
  Builtin fn = nullptr;
  if (!strcmp(name, "lastIndexOf")) fn = V8B_ArrayPrototypeLastIndexOf;
  else if (!strcmp(name, "indexOf")) fn = V8B_ArrayIndexOf;
  else { napi_throw_error(env, nullptr, "unknown"); return nullptr; }
  // argv: name, target function, receiver, args...
  uint64_t frame[16] = {0};
  size_t nargs = argc - 3;
  frame[2] = tagged(argv[2]);
  for (size_t i = 0; i < nargs; i++) frame[3 + i] = tagged(argv[3 + i]);
  uint64_t context = *(uint64_t*)((void* (*)(void*))sym("_ZN2v87Isolate17GetCurrentContextEv"))(yk_v8_isolate);
  uint64_t r = fn((uint64_t)frame, tagged(argv[1]), yk_v8_root_undefined_value, nargs + 1, context);
  napi_value out;
  if ((r & 1) == 0) { napi_create_int64(env, (int64_t)r >> 32, &out); return out; }
  if (*(uint64_t*)(r - 1) == yk_v8_root_heap_number_map) { double d; memcpy(&d, (void*)(r + 7), 8); napi_create_double(env, d, &out); return out; }
  napi_create_string_utf8(env, "?", NAPI_AUTO_LENGTH, &out); return out;
}
NAPI_MODULE_INIT() {
  init_leaves();
  napi_value f; napi_create_function(env, "call", NAPI_AUTO_LENGTH, Call, nullptr, &f);
  napi_set_named_property(env, exports, "call", f);
  return exports;
}
