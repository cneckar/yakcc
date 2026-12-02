// SPDX-License-Identifier: Apache-2.0
// What Node's startup does for a binding's context (#1367), until env.cc's Environment is shaved:
// the context tagged as Node's (ContextEmbedderTag, node/src's own code) and given an Environment,
// of Environment's size, whose isolate is set, and its principal realm, whose context is this one
// (env->context(), as the bindings' argument parsing asks it): what Environment::GetCurrent and
// the bindings read. Nothing else of either is made; a binding that reads more traps.
// (The standard library's headers first, untouched; Environment's members opened to name its
// isolate's offset.)
#include <bits/stdc++.h>
#define private public
#define protected public
#include "env-inl.h"
#undef private
#undef protected

extern "C" void *yk_node_environment(v8::Isolate *isolate, v8::Local<v8::Context> *context) {
  alignas(node::Environment) static char storage[sizeof(node::Environment)];
  auto *env = reinterpret_cast<node::Environment *>(storage);
  // (A const member, set as its constructor would.)
  std::memcpy(storage + __builtin_offsetof(node::Environment, isolate_), &isolate, sizeof isolate);
  // (The realm's context, a v8::Global: the handle the Local holds, as PersistentToLocal reads
  // it back.)
  alignas(node::PrincipalRealm) static char realm[sizeof(node::PrincipalRealm)];
  static_assert(sizeof(v8::Global<v8::Context>) == sizeof(v8::Local<v8::Context>));
  std::memcpy(realm + __builtin_offsetof(node::Realm, context_), context, sizeof *context);
  auto *principal = reinterpret_cast<node::PrincipalRealm *>(realm);
  std::memcpy(storage + __builtin_offsetof(node::Environment, principal_realm_), &principal,
              sizeof principal);
  node::ContextEmbedderTag::TagNodeContext(*context);
  (*context)->SetAlignedPointerInEmbedderData(node::ContextEmbedderIndex::kEnvironment, env);
  return env;
}

// The per-isolate data a binding's per-isolate initializer reads (NODE_BINDING_PER_ISOLATE_INIT,
// its IsolateData*): of IsolateData's size, its isolate set, its templates empty, until env.cc's
// IsolateData is shaved.
extern "C" void *yk_node_isolate_data(v8::Isolate *isolate) {
  alignas(node::IsolateData) static char storage[sizeof(node::IsolateData)];
  std::memcpy(storage + __builtin_offsetof(node::IsolateData, isolate_), &isolate, sizeof isolate);
  return storage;
}

#if NODE_HAVE_I18N_SUPPORT
#include <unicode/udata.h>
// ICU's data, as Node's startup gives it (InitializeICUDirectory: the icudt it links in).
extern "C" int yk_node_icu_data(const void *data) {
  UErrorCode err = U_ZERO_ERROR;
  udata_setCommonData(data, &err);
  return static_cast<int>(err);
}
#endif

// The Environment's options, as its constructor takes them from the per-process options
// (node_options.cc's per_process::cli_options, built by its initializer), and its IsolateData's,
// as IsolateData's takes them (per_isolate; Node's a clone, of the same values), with its
// strings, and
// bootstrapping done: what the options binding reads (getCLIOptionsValues, through
// IterateCLIOptionsScope's env->isolate_data()->options()).
#include "node_options.h"
extern "C" void yk_node_environment_options(void *environment) {
  auto *env = static_cast<node::Environment *>(environment);
  ::new (&env->options_) std::shared_ptr<node::EnvironmentOptions>(
      node::per_process::cli_options->per_isolate->per_env);
  alignas(node::IsolateData) static char data[sizeof(node::IsolateData)];
  auto *isolate_data = reinterpret_cast<node::IsolateData *>(data);
  ::new (&isolate_data->options_) std::shared_ptr<node::PerIsolateOptions>(
      node::per_process::cli_options->per_isolate);
  // (Its strings, as IsolateData::CreateProperties makes them: env->options_string() and the
  // others the binding's objects are keyed by.)
  v8::Isolate *isolate = env->isolate();
#define V(PropertyName, StringValue)                                                              \
  ::new (&isolate_data->PropertyName##_) v8::Eternal<v8::String>();                              \
  isolate_data->PropertyName##_.Set(                                                              \
      isolate, v8::String::NewFromOneByte(isolate, reinterpret_cast<const uint8_t *>(StringValue), \
                                          v8::NewStringType::kInternalized,                       \
                                          sizeof(StringValue) - 1)                                \
                   .ToLocalChecked());
  PER_ISOLATE_STRING_PROPERTIES(V)
#undef V
  // (Its realm's primordials.SafeMap.prototype, which the binding's Maps take as their
  // prototype: as primordials' makeSafe leaves it, an object of no prototype (Map's methods
  // copied onto it, which the binding does not call), so a Map given it is no longer
  // `instanceof Map`.)
  ::new (&env->principal_realm_->primordials_safe_map_prototype_object_) v8::Global<v8::Object>();
  env->principal_realm_->primordials_safe_map_prototype_object_.Reset(
      isolate, v8::Object::New(isolate, v8::Null(isolate), nullptr, nullptr, 0));
  // (A const member, set as its constructor would.)
  std::memcpy(reinterpret_cast<char *>(env) + __builtin_offsetof(node::Environment, isolate_data_),
              &isolate_data, sizeof isolate_data);
  env->principal_realm_->has_run_bootstrapping_code_ = true;
}

// The Environment's Buffer prototype, as Node's own JavaScript sets it at startup
// (setBufferPrototype, with FastBuffer.prototype): Buffer::New's typed arrays take it. Here
// Uint8Array.prototype, which FastBuffer's extends.
extern "C" void yk_node_buffer_prototype(void *environment) {
  auto *env = static_cast<node::Environment *>(environment);
  v8::Isolate *isolate = env->isolate();
  v8::Local<v8::Uint8Array> bytes = v8::Uint8Array::New(v8::ArrayBuffer::New(isolate, 0), 0, 0);
  env->set_buffer_prototype_object(bytes->GetPrototype().As<v8::Object>());
}
