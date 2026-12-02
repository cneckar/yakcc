// SPDX-License-Identifier: Apache-2.0
// Test scaffolding for raise-turbofan-node.test.ts (#1366): V8's built-ins, as raise-turbofan.ts
// writes them, run inside Node on Node's own heap. Node v22 builds V8 without pointer compression or
// the sandbox, so a tagged value is the address Node's handles hold. The leaves are Node's own:
// - roots, read from the isolate's roots table by name (RootsTable::root_names_, which Node exports);
// - the other heap constants, all internalized strings, interned from their text;
// - V8's runtime functions, called by their exported symbols;
// - allocation, through Runtime_AllocateInYoungGeneration or ...InOldGeneration, as V8's code asks;
//   the cases run with a young generation too large to fill, and a full collection before each
//   call, so no scavenge moves an object under the C code's raw pointers.
// A built-in the set does not raise (the JavaScript call trampoline) or a C function aborts, so a
// case that reaches one fails loudly. Not an atom.
//
// The test writes builtins.cc (raise-turbofan.ts's output), leaves.inc (the leaves it names) and
// table.inc (the built-ins by name) and dispatch.inc (the dispatch leaves) next to this file. call(builtin, target, receiver, ...args) runs a raised JavaScript built-in as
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
extern "C" void* yk_v8_isolate = 0;
static void* handle(uint64_t value) {
  static auto create = (void* (*)(void*, uint64_t))sym("_ZN2v811HandleScope12CreateHandleEPNS_8internal7IsolateEm");
  return create(yk_v8_isolate, value);
}
extern "C" uint64_t yk_v8_root_exception;
// V8's JavaScript call (Call_ReceiverIsAny, an assembly trampoline lane:native provides): here
// Node's v8::Function::Call, the receiver and arguments read from the frame the raised code built.
static uint64_t js_call(uint64_t fp, uint64_t function, uint64_t argc, uint64_t context) {
  static auto call = (uint64_t* (*)(void*, void*, void*, int, void**))sym(
      "_ZN2v88Function4CallENS_5LocalINS_7ContextEEENS1_INS_5ValueEEEiPS5_");
  const uint64_t* frame = (const uint64_t*)fp;
  int n = (int)argc - 1;
  void* argv[16];
  for (int i = 0; i < n && i < 16; i++) argv[i] = handle(frame[3 + i]);
  uint64_t* result = call(handle(function), handle(context), handle(frame[2]), n, argv);
  return result == nullptr ? yk_v8_root_exception : *result;
}
// V8's construct (Construct, an assembly trampoline too): Node's v8::Function::NewInstance, the
// arguments from the frame (above the receiver's slot). The new target is the target here (species
// construction of an Array).
static uint64_t js_construct(uint64_t fp, uint64_t target, uint64_t, uint64_t argc, uint64_t context) {
  static auto construct = (uint64_t* (*)(void*, void*, int, void**))sym(
      "_ZNK2v88Function11NewInstanceENS_5LocalINS_7ContextEEEiPNS1_INS_5ValueEEE");
  const uint64_t* frame = (const uint64_t*)fp;
  int n = (int)argc - 1;
  void* argv[16];
  for (int i = 0; i < n && i < 16; i++) argv[i] = handle(frame[3 + i]);
  uint64_t* result = construct(handle(target), handle(context), n, argv);
  return result == nullptr ? yk_v8_root_exception : *result;
}
#include "builtins.cc"
#include "leaves.inc"
extern "C" uint64_t yk_v8_isolate_root = 0;
extern "C" uint64_t yk_v8_second_result = 0;
// Allocation where V8's code asks for it (AllocateRaw[Young] or [Old]): its stores into an object
// it has just allocated young skip the write barrier, as V8's do. The cases run with a young
// generation too large to fill, so no scavenge moves an object while the C code holds its address.
static uint64_t allocate_in(bool young, int n, uint64_t* a, void* i) {
  static auto in_young = (uint64_t (*)(int, uint64_t*, void*))sym("_ZN2v88internal33Runtime_AllocateInYoungGenerationEiPmPNS0_7IsolateE");
  static auto in_old = (uint64_t (*)(int, uint64_t*, void*))sym("_ZN2v88internal31Runtime_AllocateInOldGenerationEiPmPNS0_7IsolateE");
  return (young ? in_young : in_old)(n, a, i);
}
extern "C" uint64_t yk_v8_allocate(uint64_t size, uint32_t young) {
  // RuntimeArguments: the first argument (the size, a Smi) at the pointer, the next (flags) below.
  uint64_t a[2] = {0, size << 32};
  return allocate_in(young != 0, 2, &a[1], yk_v8_isolate);
}
// V8's write barrier, from its page flags (a page is 256 KB; its flags are its first word): a store
// of a young object into an old one is remembered, and one during incremental marking marked.
extern "C" void yk_v8_write_barrier(uint64_t object, uint64_t slot, uint64_t value) {
  if ((value & 1) == 0) return;
  const uint64_t kYoung = (1u << 3) | (1u << 4), kMarking = 1u << 5, kPage = ~(uint64_t)((1 << 18) - 1);
  uint64_t object_flags = *(uint64_t*)(object & kPage), value_flags = *(uint64_t*)(value & kPage);
  if (!(object_flags & kYoung) && (value_flags & kYoung)) {
    static auto generational = (void (*)(uint64_t, uint64_t, uint64_t))sym(
        "_ZN2v88internal4Heap23GenerationalBarrierSlowENS0_6TaggedINS0_10HeapObjectEEEmS4_");
    generational(object, slot, value);
  }
  if (object_flags & kMarking) {
    static auto marking = (void (*)(uint64_t, uint64_t, uint64_t))sym(
        "_ZN2v88internal12WriteBarrier11MarkingSlowENS0_6TaggedINS0_10HeapObjectEEENS0_18FullHeapObjectSlotES4_");
    marking(object, slot, value);
  }
}
extern "C" uint32_t yk_v8_stack_pointer_greater_than(uint64_t) { return 1; }

static void init_leaves() {
  void* isolate = ((void* (*)())sym("_ZN2v87Isolate10GetCurrentEv"))();
  yk_v8_isolate = isolate;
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
  // Built-ins' Code objects, by name (a new closure's code): Builtins::code reads only the isolate
  // its Builtins holds, its first member, so a two-word stand-in for isolate->builtins() serves.
  {
    auto name_of = (const char* (*)(int))sym("_ZN2v88internal8Builtins4nameENS0_7BuiltinE");
    auto code_of = (uint64_t (*)(void*, int))sym("_ZN2v88internal8Builtins4codeENS0_7BuiltinE");
    struct { void* isolate; bool initialized; } builtins = {isolate, true};
    size_t want = 0, got = 0;
    while (BUILTIN_VALUES[want].slot != nullptr) want++;
    // Stops once every name is found, so it reads no id past the last built-in.
    for (int id = 0; got < want && id < 4000; id++) {
      const char* nm = name_of(id);
      for (size_t k = 0; k < want; k++)
        if (*BUILTIN_VALUES[k].slot == 0 && strcmp(nm, BUILTIN_VALUES[k].name) == 0) {
          *BUILTIN_VALUES[k].slot = code_of(&builtins, id);
          got++;
        }
    }
    if (got != want) { fprintf(stderr, "built-ins found %zu of %zu\n", got, want); abort(); }
  }
  // External references, from the isolate's ExternalReferenceTable: its names are V8's static
  // ref_name_ (Node exports it), its addresses are in the isolate's data. The table is found by a
  // runtime function's entry, whose address Node exports too.
  const char* const* ref_names = (const char* const*)sym("_ZN2v88internal22ExternalReferenceTable9ref_name_E");
  uint64_t stack_guard = (uint64_t)sym("_ZN2v88internal18Runtime_StackGuardEiPmPNS0_7IsolateE");
  int stack_guard_index = -1, count = 0;
  for (int i = 0; i < 4000 && ref_names[i] != nullptr; i++, count++)
    if (strcmp(ref_names[i], "Runtime::StackGuard") == 0) stack_guard_index = i;
  if (stack_guard_index < 0) { fprintf(stderr, "no Runtime::StackGuard in the table\n"); abort(); }
  uint64_t* table = nullptr;
  for (uint64_t* q = (uint64_t*)isolate; q < (uint64_t*)isolate + 65536; q++)
    if (*q == stack_guard && q - stack_guard_index >= (uint64_t*)isolate) { table = q - stack_guard_index; break; }
  if (table == nullptr) { fprintf(stderr, "no external reference table\n"); abort(); }
  for (int k = 0; EXTERNALS[k].slot != nullptr; k++) {
    // The reference's name as raise-turbofan.ts makes it an identifier.
    for (int i = 0; i < count; i++) {
      char id[256]; size_t n = 0; bool sep = false;
      for (const char* c = ref_names[i]; *c && n < sizeof id - 1; c++) {
        bool word = (*c >= 'a' && *c <= 'z') || (*c >= 'A' && *c <= 'Z') || (*c >= '0' && *c <= '9') || *c == '_';
        if (word) { if (sep && n > 0) id[n++] = '_'; id[n++] = *c; sep = false; } else sep = true;
      }
      id[n] = 0;
      if (strcmp(id, EXTERNALS[k].name) == 0) { *EXTERNALS[k].slot = table[i]; break; }
    }
    if (*EXTERNALS[k].slot == 0) {
      // Not a table entry: the ones raise-turbofan names after the isolate itself.
      if (!strcmp(EXTERNALS[k].name, "isolate")) *EXTERNALS[k].slot = (uint64_t)isolate;
      else if (!strcmp(EXTERNALS[k].name, "Isolate_isolate_root")) *EXTERNALS[k].slot = (uint64_t)isolate + 128;
      else *EXTERNALS[k].slot = (uint64_t)&dummy_slot;
    }
  }
  yk_v8_isolate_root = (uint64_t)isolate + 128;  // kRootRegisterBias on x64
  // The other heap constants, internalized strings: interned from their text.
  auto new_from_utf8 = (uint64_t* (*)(void*, const char*, int, int))sym(
      "_ZN2v86String11NewFromUtf8EPNS_7IsolateEPKcNS_13NewStringTypeEi");
  for (int i = 0; HEAP_STRINGS[i].slot != nullptr; i++)
    *HEAP_STRINGS[i].slot = *new_from_utf8(isolate, HEAP_STRINGS[i].text, 1 /* kInternalized */, -1);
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
    case 2: return ((U(*)(U, U, U))fn)(fp, p[0], p[1]);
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

// A call through a built-in pointer (yk_v8_call_code_<n>, from dispatch.inc): the pointer is the
// built-in's id as a Smi; V8's name for it finds its raised function.
static const Entry* builtin_by_target(uint64_t target) {
  if ((target & 1) != 0) return nullptr;  // a Code object: not reached by the cases here
  static auto name_of = (const char* (*)(int))sym("_ZN2v88internal8Builtins4nameENS0_7BuiltinE");
  const char* name = name_of((int)((int64_t)target >> 32));
  for (const Entry& x : BUILTINS)
    if (!strcmp(x.name, name)) return &x;
  return nullptr;
}
static uint64_t dispatch(uint64_t target, uint64_t fp, const uint64_t* args, int n) {
  const Entry* e = builtin_by_target(target);
  if (e == nullptr) {
    // Which: the built-in's name, so the graphs to add are known.
    static char why[160];
    static auto name_of = (const char* (*)(int))sym("_ZN2v88internal8Builtins4nameENS0_7BuiltinE");
    snprintf(why, sizeof why, "a call through a target not raised: %s",
             (target & 1) != 0 ? "a Code object" : name_of((int)((int64_t)target >> 32)));
    uncovered(why);
  }
  uint64_t p[12];
  if (e->params == n + 1) {
    p[0] = 0;
    for (int i = 0; i < n; i++) p[1 + i] = args[i];
    return invoke(e->fn, fp, p, n + 1);
  }
  if (e->params != n) uncovered("a call through a built-in pointer of another arity");
  return invoke(e->fn, fp, args, n);
}
#include "dispatch.inc"

// call(builtin, target, receiver, ...args): a JavaScript built-in, called as V8 calls one. The
// receiver and arguments are in its frame, above the frame pointer. A variadic built-in (four
// parameters) takes the target, new target, argument count (with the receiver) and context; one of
// fixed arity n also takes the receiver and its n arguments (missing ones undefined) after the target.
static napi_value Call(napi_env env, napi_callback_info info) {
  size_t argc = 12;
  napi_value argv[12];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  char given[96];
  size_t len;
  napi_get_value_string_utf8(env, argv[0], given, sizeof given, &len);
  // "new Name": called as a constructor, the target its own new target (as `new Promise(...)`).
  bool construct = !strncmp(given, "new ", 4);
  const char* name = construct ? given + 4 : given;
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
  // A JavaScript frame as V8 lays one out: the function at [fp - 16] and the context at [fp - 8]
  // (StandardFrameConstants), which a built-in reads to find its own target (the Number
  // constructor, for new.target), the receiver and arguments above [fp + 8].
  uint64_t slots[18] = {0};
  uint64_t* frame = &slots[2];
  frame[2] = tagged(argv[2]);
  for (size_t i = 0; i < nargs; i++) frame[3 + i] = tagged(argv[3 + i]);
  uint64_t context = *(uint64_t*)((void* (*)(void*))sym("_ZN2v87Isolate17GetCurrentContextEv"))(yk_v8_isolate);
  frame[-2] = tagged(argv[1]);
  frame[-1] = context;
  uint64_t p[12];
  int k = e->params;
  uint64_t new_target = construct ? tagged(argv[1]) : undef;
  // A code stub with V8's JSTrampoline descriptor (TFC, as ArrayConstructor): an unused slot, then
  // the target, new target, argument count and context; its receiver and arguments are in the frame.
  bool trampoline = !strcmp(name, "ArrayConstructor");
  if (trampoline) {
    p[0] = 0; p[1] = tagged(argv[1]); p[2] = new_target; p[3] = nargs + 1; p[4] = context;
  } else if (k == 4) {
    p[0] = tagged(argv[1]); p[1] = new_target; p[2] = nargs + 1; p[3] = context;
  } else {
    int n = k - 5;
    p[0] = tagged(argv[1]);
    p[1] = frame[2];
    for (int i = 0; i < n; i++) p[2 + i] = (size_t)i < nargs ? frame[3 + i] : undef;
    p[2 + n] = new_target;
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
  return (napi_value)handle(r);
}
// stub(builtin, ...args): a code stub (BigInt's and String's operators), called with its
// descriptor's parameters, then the context where it takes one (its parameter count says so).
static napi_value Stub(napi_env env, napi_callback_info info) {
  size_t argc = 8;
  napi_value argv[8];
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
  uint64_t context = *(uint64_t*)((void* (*)(void*))sym("_ZN2v87Isolate17GetCurrentContextEv"))(yk_v8_isolate);
  uint64_t p[8] = {0};
  int k = e->params;
  size_t nargs = argc - 1;
  for (size_t i = 0; i < nargs; i++) p[1 + i] = tagged(argv[1 + i]);
  if ((int)nargs < k - 1) p[1 + nargs] = context;
  uint64_t slots[4] = {0};
  if (setjmp(uncovered_jump) != 0) {
    char message[192];
    snprintf(message, sizeof message, "uncovered: %s", uncovered_name);
    napi_throw_error(env, nullptr, message);
    return nullptr;
  }
  uint64_t r = invoke(e->fn, (uint64_t)&slots[2], p, k);
  if (r == yk_v8_root_exception) {
    napi_throw_error(env, nullptr, "the built-in threw");
    return nullptr;
  }
  return (napi_value)handle(r);
}
NAPI_MODULE_INIT() {
  init_leaves();
  napi_value f; napi_create_function(env, "call", NAPI_AUTO_LENGTH, Call, nullptr, &f);
  napi_set_named_property(env, exports, "call", f);
  napi_value g; napi_create_function(env, "stub", NAPI_AUTO_LENGTH, Stub, nullptr, &g);
  napi_set_named_property(env, exports, "stub", g);
  return exports;
}
