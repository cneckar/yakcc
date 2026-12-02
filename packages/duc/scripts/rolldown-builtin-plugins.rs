// SPDX-License-Identifier: Apache-2.0
//! vite 8's built-in plugins and rolldown's general transform behind one C entry, raised from Rust
//! for yakcc (#1517). rolldown-transform-check.ts copies this file into its `yk_transform` crate as
//! `src/builtin_plugins.rs`; rolldown-binding-shim.cjs answers vite through the driver it links.
//!
//! vite 8's built-in plugins as vitest calls them through rolldown's `BindingCallableBuiltinPlugin`
//! (#1517): one JSON line in, one out. `{"kind":"plugin","pid","plugin","options"}` makes a plugin,
//! kept by its id as vite keeps it; `{"kind":"call","pid","hook","args"}` calls its `getOrder`,
//! `resolveId`, `load` or `transform` and answers the hook's output as JSON (`null` for none);
//! `{"kind":"transform","filename","code","options"}` is rolldown's transform with vite's options.
//! The config's JavaScript callbacks (vite-resolve's finalizers, subpath imports, warnings) answer
//! nothing: on yakcc's runs, the addon answers the same with callbacks that answer nothing.

use std::{cell::RefCell, collections::HashMap, sync::Arc};

use arcstr::ArcStr;
use rolldown_common::{ImportKind, ModuleIdx, ModuleType, PluginIdx, ResolvedExternal, side_effects::HookSideEffects};
use rolldown_plugin::{
  CustomField, HookLoadArgs, HookResolveIdArgs, HookTransformArgs, LoadPluginContext, PluginContext,
  Pluginable, TransformPluginContext,
};
use rolldown_plugin_vite_resolve::{
  ResolveIdOptionsScan, ResolveOptionsExternal, ResolveOptionsNoExternal, ViteResolveOptions,
  ViteResolvePlugin, ViteResolveResolveOptions,
};
use rolldown_utils::{js_regex::HybridRegex, pattern_filter::StringOrRegex, unique_arc::UniqueArc};
use serde_json::{Map, Value, json};

thread_local! {
  static PLUGINS: RefCell<HashMap<String, Arc<dyn Pluginable>>> = RefCell::new(HashMap::new());
}

fn strings(v: &Value) -> Vec<String> {
  v.as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()).unwrap_or_default()
}
fn string_or_regex(v: &Value) -> anyhow::Result<Vec<StringOrRegex>> {
  let mut out = vec![];
  for item in v.as_array().into_iter().flatten() {
    if let Some(s) = item.as_str() {
      out.push(StringOrRegex::String(s.to_string()));
    } else if let Some(source) = item.get("regex").and_then(Value::as_str) {
      let flags = item.get("flags").and_then(Value::as_str).unwrap_or("");
      out.push(StringOrRegex::Regex(HybridRegex::with_flags(source, flags)?));
    }
  }
  Ok(out)
}
fn flag(v: &Value, k: &str) -> bool {
  v.get(k).and_then(Value::as_bool).unwrap_or(false)
}

fn vite_resolve(o: &Value) -> anyhow::Result<ViteResolvePlugin> {
  let r = &o["resolveOptions"];
  let resolve_options = ViteResolveResolveOptions {
    is_build: flag(r, "isBuild"),
    is_production: flag(r, "isProduction"),
    as_src: flag(r, "asSrc"),
    prefer_relative: flag(r, "preferRelative"),
    is_require: r.get("isRequire").and_then(Value::as_bool),
    root: r["root"].as_str().unwrap_or("").to_string(),
    scan: flag(r, "scan"),
    main_fields: strings(&r["mainFields"]),
    conditions: strings(&r["conditions"]),
    external_conditions: strings(&r["externalConditions"]),
    extensions: strings(&r["extensions"]),
    try_index: flag(r, "tryIndex"),
    try_prefix: r.get("tryPrefix").and_then(Value::as_str).map(str::to_string),
    preserve_symlinks: flag(r, "preserveSymlinks"),
    tsconfig_paths: flag(r, "tsconfigPaths"),
  };
  let external = if o["external"] == Value::Bool(true) {
    ResolveOptionsExternal::True
  } else {
    ResolveOptionsExternal::Vec(strings(&o["external"]))
  };
  let no_external = if o["noExternal"] == Value::Bool(true) {
    ResolveOptionsNoExternal::new_true()
  } else {
    ResolveOptionsNoExternal::new_vec(string_or_regex(&o["noExternal"])?)
  };
  Ok(ViteResolvePlugin::new(ViteResolveOptions {
    resolve_options,
    environment_consumer: o["environmentConsumer"].as_str().unwrap_or("").to_string(),
    environment_name: o["environmentName"].as_str().unwrap_or("").to_string(),
    builtins: string_or_regex(&o["builtins"])?,
    external,
    no_external,
    dedupe: strings(&o["dedupe"]),
    disable_cache: flag(o, "disableCache"),
    legacy_inconsistent_cjs_interop: flag(o, "legacyInconsistentCjsInterop"),
    finalize_bare_specifier: None,
    finalize_other_specifiers: None,
    resolve_subpath_imports: Arc::new(|_, _, _, _| Box::pin(async { Ok(None) })),
    on_warn: None,
    on_debug: None,
    yarn_pnp: flag(o, "yarnPnp"),
  }))
}

fn make(name: &str, o: &Value) -> anyhow::Result<Arc<dyn Pluginable>> {
  Ok(match name {
    "builtin:vite-resolve" => Arc::new(vite_resolve(o)?),
    "builtin:vite-json" => {
      use rolldown_plugin_vite_json::{ViteJsonPlugin, ViteJsonPluginStringify};
      Arc::new(ViteJsonPlugin {
        minify: flag(o, "minify"),
        named_exports: flag(o, "namedExports"),
        stringify: match &o["stringify"] {
          Value::Bool(true) => ViteJsonPluginStringify::True,
          Value::Bool(false) => ViteJsonPluginStringify::False,
          _ => ViteJsonPluginStringify::Auto,
        },
      })
    }
    "builtin:vite-wasm-fallback" => Arc::new(rolldown_plugin_vite_wasm_fallback::ViteWasmFallbackPlugin),
    "builtin:oxc-runtime" => Arc::new(rolldown_plugin_oxc_runtime::OxcRuntimePlugin),
    _ => anyhow::bail!("no built-in plugin {name}"),
  })
}

fn side_effects(s: HookSideEffects) -> Value {
  match s {
    HookSideEffects::True => json!(true),
    HookSideEffects::False => json!(false),
    HookSideEffects::NoTreeshake => json!("no-treeshake"),
  }
}

fn context() -> Arc<TransformPluginContext> {
  Arc::new(TransformPluginContext::new(
    PluginContext::new_napi_context(),
    UniqueArc::new(vec![]).weak_ref(),
    ArcStr::default(),
    ArcStr::default(),
    ModuleIdx::new(0),
    PluginIdx::new(0),
    None,
  ))
}

fn call(plugin: &Arc<dyn Pluginable>, hook: &str, args: &[Value]) -> anyhow::Result<Value> {
  let ctx = context();
  let s = |i: usize| args.get(i).and_then(Value::as_str);
  futures::executor::block_on(async {
    Ok(match hook {
      "resolveId" => {
        let opts = args.get(2).cloned().unwrap_or(Value::Null);
        let mut custom = CustomField::default();
        custom.insert(ResolveIdOptionsScan, flag(&opts, "scan"));
        let out = plugin
          .call_resolve_id(
            &ctx.inner,
            &HookResolveIdArgs {
              specifier: s(0).unwrap_or(""),
              importer: s(1),
              is_entry: flag(&opts, "isEntry"),
              kind: ImportKind::Import,
              custom: Arc::new(custom),
            },
          )
          .await?;
        match out {
          None => Value::Null,
          Some(r) => {
            let mut m = Map::new();
            m.insert("id".into(), json!(r.id.to_string()));
            if let Some(e) = r.external {
              m.insert(
                "external".into(),
                match e {
                  ResolvedExternal::Bool(b) => json!(b),
                  ResolvedExternal::Absolute => json!("absolute"),
                  ResolvedExternal::Relative => json!("relative"),
                },
              );
            }
            if let Some(se) = r.side_effects {
              m.insert("moduleSideEffects".into(), side_effects(se));
            }
            Value::Object(m)
          }
        }
      }
      "load" => {
        let module_idx = ModuleIdx::new(0);
        let load_ctx = Arc::new(LoadPluginContext::new(ctx.inner.clone(), module_idx));
        match plugin.call_load(load_ctx, &HookLoadArgs { id: s(0).unwrap_or(""), module_idx, asserted_module_type: None }).await? {
          None => Value::Null,
          Some(r) => {
            let mut m = Map::new();
            m.insert("code".into(), json!(r.code.to_string()));
            if let Some(map) = r.map {
              m.insert("map".into(), json!(map.to_json_string()));
            }
            if let Some(se) = r.side_effects {
              m.insert("moduleSideEffects".into(), side_effects(se));
            }
            Value::Object(m)
          }
        }
      }
      "transform" => {
        let module_type = args
          .get(2)
          .and_then(|o| o.get("moduleType"))
          .and_then(Value::as_str)
          .map(ModuleType::from_known_str)
          .transpose()?
          .unwrap_or(ModuleType::Js);
        match plugin
          .call_transform(ctx, &HookTransformArgs { id: s(1).unwrap_or(""), code: &s(0).unwrap_or("").to_string(), module_type: &module_type })
          .await?
        {
          None => Value::Null,
          Some(r) => {
            let mut m = Map::new();
            if let Some(c) = r.code {
              m.insert("code".into(), json!(c));
            }
            if let Some(se) = r.side_effects {
              m.insert("moduleSideEffects".into(), side_effects(se));
            }
            if let Some(t) = r.module_type {
              m.insert("moduleType".into(), json!(t.to_string()));
            }
            Value::Object(m)
          }
        }
      }
      "getOrder" => {
        let meta = match s(0).unwrap_or("") {
          "resolveId" => plugin.call_resolve_id_meta(),
          "load" => plugin.call_load_meta(),
          "transform" => plugin.call_transform_meta(),
          "watchChange" => plugin.call_watch_change_meta(),
          _ => None,
        };
        match meta.and_then(|m| m.order) {
          Some(rolldown_plugin::PluginOrder::Post) => json!("post"),
          Some(_) => json!("pre"),
          None => Value::Null,
        }
      }
      _ => anyhow::bail!("no hook {hook}"),
    })
  })
}

/// `{"kind":"transform","filename","code","options"}`: rolldown's `transformSync` with vite's
/// options (`lang`, `sourcemap`, `target`, `jsx.development`; any other is refused), through the
/// process's tsconfig cache, as vite calls it. The code and the map, or an error.
fn transform(v: &Value) -> anyhow::Result<Value> {
  use napi::Either;
  use rolldown_binding::options::binding_transform_options::BindingEnhancedTransformOptions;
  let o = &v["options"];
  for (k, _) in o.as_object().into_iter().flatten() {
    if !["lang", "sourcemap", "target", "jsx"].contains(&k.as_str()) {
      anyhow::bail!("transform option {k}");
    }
  }
  let jsx = match o.get("jsx") {
    None | Some(Value::Null) => None,
    Some(j) => {
      if j.as_object().is_some_and(|m| m.keys().any(|k| k != "development")) {
        anyhow::bail!("jsx option");
      }
      Some(Either::B(oxc_transform_napi::JsxOptions {
        runtime: None,
        development: j.get("development").and_then(Value::as_bool),
        throw_if_namespace: None,
        pure: None,
        import_source: None,
        pragma: None,
        pragma_frag: None,
        refresh: None,
      }))
    }
  };
  let options = BindingEnhancedTransformOptions {
    lang: o.get("lang").and_then(Value::as_str).map(str::to_string),
    sourcemap: o.get("sourcemap").and_then(Value::as_bool),
    target: o.get("target").and_then(Value::as_str).map(|t| Either::A(t.to_string())),
    jsx,
    ..Default::default()
  };
  let filename = v["filename"].as_str().unwrap_or("").to_string();
  let code = v["code"].as_str().unwrap_or("").to_string();
  let r = crate::TSCONFIGS.with(|cache| {
    rolldown_binding::transform::enhanced_transform_sync(filename, code, Some(options), Some(cache), false)
  })?;
  if !r.errors.is_empty() {
    anyhow::bail!("transform errors");
  }
  Ok(json!({
    "code": r.code,
    "map": r.map.map(|m| json!({ "mappings": m.mappings, "names": m.names, "sources": m.sources, "file": m.file })),
  }))
}

pub fn line(input: &str) -> anyhow::Result<String> {
  let v: Value = serde_json::from_str(input)?;
  if v["kind"] == "transform" {
    return Ok(serde_json::to_string(&transform(&v)?)?);
  }
  let pid = v["pid"].as_str().unwrap_or("").to_string();
  if v["kind"] == "plugin" {
    let p = make(v["plugin"].as_str().unwrap_or(""), &v["options"])?;
    PLUGINS.with(|m| m.borrow_mut().insert(pid, p));
    return Ok("ok".into());
  }
  let p = PLUGINS.with(|m| m.borrow().get(&pid).cloned()).ok_or_else(|| anyhow::anyhow!("no plugin {pid}"))?;
  let args = v["args"].as_array().cloned().unwrap_or_default();
  Ok(serde_json::to_string(&call(&p, v["hook"].as_str().unwrap_or(""), &args)?)?)
}

/// One line of the built-in plugins' protocol (see `builtin_plugins`): its answer's length (written
/// to out if it fits), or usize::MAX on an error.
#[unsafe(no_mangle)]
pub extern "C" fn yk_builtin_plugin(p: *const u8, n: usize, out: *mut u8, cap: usize) -> usize {
  let input = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(p, n) }).into_owned();
  match line(&input) {
    Ok(s) => {
      if s.len() <= cap {
        unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), out, s.len()) };
      }
      s.len()
    }
    Err(_) => usize::MAX,
  }
}
