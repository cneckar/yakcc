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
// The test writes builtins.cc (raise-turbofan.ts's output), leaves.inc (the leaves it names) and
// table.inc (the built-ins by name) next to this file. call(builtin, target, receiver, ...args) runs a raised JavaScript built-in as
// V8 calls one and returns its result, a value of Node's heap.
#include <dlfcn.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <node_api.h>
#include "v8-internal.h"
static uint64_t dummy_slot = 0;
// A leaf the set does not cover (a built-in not raised, a C function) ends the call: back to Call,
// which throws, so one uncovered path fails its case, not the process.
static jmp_buf uncovered_jump;
static char uncovered_name[128];
[[noreturn]] static void uncovered(const char* what) {
  snprintf(uncovered_name, sizeof uncovered_name, "%s", what);
  longjmp(uncovered_jump, 1);
}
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

// A raised built-in by name: its parameter count (Parameter[-1] .. Parameter[params - 2]) and its
// function, for every graph in the set (BUILTINS, from leaves.inc).
struct Entry {
  const char* name;
  int params;
  void* fn;
};
#include "table.inc"

static uint64_t invoke(void* fn, uint64_t fp, const uint64_t* p, int k) {
  typedef uint64_t U;
  switch (k) {
    case 3: return ((U(*)(U, U, U, U))fn)(fp, p[0], p[1], p[2]);
    case 4: return ((U(*)(U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3]);
    case 5: return ((U(*)(U, U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3], p[4]);
    case 6: return ((U(*)(U, U, U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3], p[4], p[5]);
    case 7: return ((U(*)(U, U, U, U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3], p[4], p[5], p[6]);
    case 8: return ((U(*)(U, U, U, U, U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7]);
    case 9: return ((U(*)(U, U, U, U, U, U, U, U, U, U))fn)(fp, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7], p[8]);
    default: fprintf(stderr, "%d parameters\n", k); abort();
  }
}

// call(builtin, target, receiver, ...args): a JavaScript built-in, called as V8 calls one. The
// receiver and arguments are in its frame, above the frame pointer. A variadic built-in (four
// parameters) takes the target, new target, argument count (with the receiver) and context; one of
// fixed arity n also takes the receiver and its n arguments (missing ones undefined) after the target.
static napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 12;
  napi_value argv[12];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  char name[96];
  size_t len;
  napi_get_value_string_utf8(env, argv[0], name, sizeof name, &len);
  const Entry* e = nullptr;
  for (const Entry& x : BUILTINS)
    if (!strcmp(x.name, name)) e = &x;
  if (e == nullptr) {
    napi_throw_error(env, nullptr, "not a raised built-in");
    return nullptr;
  }
  auto tagged = [](napi_value v) { return *(uint64_t*)v; };
  uint64_t undef = yk_v8_root_undefined_value;
  size_t nargs = argc - 3;
  uint64_t frame[16] = {0};
  frame[2] = tagged(argv[2]);
  for (size_t i = 0; i < nargs; i++) frame[3 + i] = tagged(argv[3 + i]);
  uint64_t context = *(uint64_t*)((void* (*)(void*))sym("_ZN2v87Isolate17GetCurrentContextEv"))(yk_v8_isolate);
  uint64_t p[12];
  int k = e->params;
  if (k == 4) {
    p[0] = tagged(argv[1]); p[1] = undef; p[2] = nargs + 1; p[3] = context;
  } else {
    int n = k - 5;
    p[0] = tagged(argv[1]);
    p[1] = frame[2];
    for (int i = 0; i < n; i++) p[2 + i] = (size_t)i < nargs ? frame[3 + i] : undef;
    p[2 + n] = undef;
    p[3 + n] = nargs + 1;
    p[4 + n] = context;
  }
  if (setjmp(uncovered_jump) != 0) {
    char message[192];
    snprintf(message, sizeof message, "uncovered: %s", uncovered_name);
    napi_throw_error(env, nullptr, message);
    return nullptr;
  }
  uint64_t r = invoke(e->fn, (uint64_t)frame, p, k);
  if (r == yk_v8_root_exception) {
    napi_throw_error(env, nullptr, "the built-in threw");
    return nullptr;
  }
  static auto create = (uint64_t* (*)(void*, uint64_t))sym("_ZN2v811HandleScope12CreateHandleEPNS_8internal7IsolateEm");
  return (napi_value)create(yk_v8_isolate, r);
}
NAPI_MODULE_INIT() {
  init_leaves();
  napi_value f; napi_create_function(env, "call", NAPI_AUTO_LENGTH, Call, nullptr, &f);
  napi_set_named_property(env, exports, "call", f);
  return exports;
}
