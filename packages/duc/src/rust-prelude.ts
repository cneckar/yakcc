// SPDX-License-Identifier: Apache-2.0
/**
 * The Rust runtime a lowered graph runs on (#1278): JavaScript's meaning for the graph's operations,
 * as GO_PRELUDE gives it in Go. Every value is a `V`; arrays and objects are shared (`Rc<RefCell>`)
 * as JavaScript's are; a function is `V::Fun`. A throw unwinds with its value kept aside (no panic
 * message), and `try` catches it with `catch_unwind`. Standard library only.
 */
export const RUST_PRELUDE = String.raw`#![allow(unused, non_snake_case, unused_mut, unreachable_code, unused_variables, dead_code, unused_parens, unused_braces)]
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Clone)]
pub enum V {
    Undef,
    Null,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    Arr(Rc<RefCell<Vec<V>>>),
    Obj(Rc<RefCell<Obj>>),
    Fun(Rc<dyn Fn(Vec<V>) -> V>),
    Err(Rc<JsErr>),
    Re(Rc<Re>),
    Sym(Rc<Sym>),
    Coll(Rc<RefCell<Coll>>),
    Iter(Rc<RefCell<Iter>>),
    Builtin(fn(V, Vec<V>) -> V),
    Buf(Rc<RefCell<Vec<u8>>>),
    View(Rc<ByteView>),
}

// A DataView, or a Uint8Array: a window on an ArrayBuffer.
pub struct ByteView {
    pub buffer: Rc<RefCell<Vec<u8>>>,
    pub offset: usize,
    pub length: usize,
    pub typed: bool,
}

fn range_error(msg: String) -> ! {
    throw(V::Err(Rc::new(JsErr { kind: "RangeError".to_string(), message: msg })))
}

// ToIndex (ECMA-262 7.1.22).
fn to_index(v: &V, message: &str) -> usize {
    if let V::Undef = v {
        return 0;
    }
    let i = position(v, 0.0);
    if i < 0.0 || i > 9007199254740991.0 {
        range_error(message.to_string());
    }
    i as usize
}

pub fn new_array_buffer(len: V) -> V {
    V::Buf(Rc::new(RefCell::new(vec![0u8; to_index(&len, "Invalid array buffer length")])))
}

pub fn new_data_view(buf: V, off: V, length: V) -> V {
    let b = match &buf { V::Buf(b) => b.clone(), _ => type_error("First argument to DataView constructor must be an ArrayBuffer".to_string()) };
    let o = to_index(&off, &format!("Start offset {} is outside the bounds of the buffer", str_of(&off)));
    let size = b.borrow().len();
    if o > size {
        range_error(format!("Start offset {} is outside the bounds of the buffer", o));
    }
    let len = if let V::Undef = length { size - o } else { to_index(&length, &format!("Invalid DataView length {}", str_of(&length))) };
    if o + len > size {
        range_error(format!("Invalid DataView length {}", str_of(&length)));
    }
    V::View(Rc::new(ByteView { buffer: b, offset: o, length: len, typed: false }))
}

fn to_uint8(x: &V) -> u8 {
    let f = num(x);
    if !f.is_finite() {
        return 0;
    }
    ((f.trunc() % 256.0 + 256.0) % 256.0) as u8
}

fn to_length(x: &V) -> usize {
    let f = position(x, 0.0);
    if f <= 0.0 { 0 } else { f.min(9007199254740991.0) as usize }
}

fn is_iterable(x: &V) -> bool {
    match x {
        V::Arr(_) | V::Str(_) | V::Coll(_) | V::Iter(_) => true,
        V::View(v) => v.typed,
        _ => false,
    }
}

pub fn new_uint8_array(src: V, off: V, length: V) -> V {
    match &src {
        V::Buf(b) => {
            let o = to_index(&off, &format!("Start offset {} is outside the bounds of the buffer", str_of(&off)));
            let size = b.borrow().len();
            if o > size {
                range_error(format!("Start offset {} is outside the bounds of the buffer", o));
            }
            let len = if let V::Undef = length { size - o } else { to_index(&length, &format!("Invalid typed array length: {}", str_of(&length))) };
            if o + len > size {
                range_error(format!("Invalid typed array length: {}", len));
            }
            V::View(Rc::new(ByteView { buffer: b.clone(), offset: o, length: len, typed: true }))
        }
        V::Undef | V::Null | V::Bool(_) | V::Num(_) | V::Str(_) => {
            let len = if is_nullish(&src) { 0 } else { to_index(&src, &format!("Invalid typed array length: {}", str_of(&src))) };
            V::View(Rc::new(ByteView { buffer: Rc::new(RefCell::new(vec![0u8; len])), offset: 0, length: len, typed: true }))
        }
        _ => {
            let items: Vec<V> = if is_iterable(&src) {
                values(src.clone())
            } else {
                (0..to_length(&get(src.clone(), "length"))).map(|i| idx(src.clone(), n(i as f64))).collect()
            };
            let bytes: Vec<u8> = items.iter().map(to_uint8).collect();
            let len = bytes.len();
            V::View(Rc::new(ByteView { buffer: Rc::new(RefCell::new(bytes)), offset: 0, length: len, typed: true }))
        }
    }
}

fn view_of(v: &V, name: &str) -> Rc<ByteView> {
    match v {
        V::View(b) if !b.typed => b.clone(),
        _ => type_error(format!("Method DataView.prototype.{} called on incompatible receiver {}", name, str_of(v))),
    }
}

fn view_size(kind: &str) -> usize {
    match kind { "Int8" | "Uint8" => 1, "Int16" | "Uint16" => 2, "Int32" | "Uint32" | "Float32" => 4, _ => 8 }
}

pub fn view_get(kind: &str, v: V, args: Vec<V>) -> V {
    let b = view_of(&v, &format!("get{}", kind));
    let size = view_size(kind);
    let i = to_index(&arg0(&args, 0), "Offset is outside the bounds of the DataView");
    if i + size > b.length {
        range_error("Offset is outside the bounds of the DataView".to_string());
    }
    let data = b.buffer.borrow();
    let mut p: Vec<u8> = data[b.offset + i..b.offset + i + size].to_vec();
    if !truthy(&arg0(&args, 1)) {
        p.reverse();
    }
    // p is little-endian now.
    let mut raw = [0u8; 8];
    raw[..size].copy_from_slice(&p);
    let u = u64::from_le_bytes(raw);
    n(match kind {
        "Int8" => (u as u8 as i8) as f64,
        "Uint8" => (u as u8) as f64,
        "Int16" => (u as u16 as i16) as f64,
        "Uint16" => (u as u16) as f64,
        "Int32" => (u as u32 as i32) as f64,
        "Uint32" => (u as u32) as f64,
        "Float32" => f32::from_bits(u as u32) as f64,
        _ => f64::from_bits(u),
    })
}

pub fn view_set(kind: &str, v: V, args: Vec<V>) -> V {
    let b = view_of(&v, &format!("set{}", kind));
    let size = view_size(kind);
    let i = to_index(&arg0(&args, 0), "Offset is outside the bounds of the DataView");
    let x = num(&arg0(&args, 1));
    if i + size > b.length {
        range_error("Offset is outside the bounds of the DataView".to_string());
    }
    let bits: u64 = match kind {
        "Float32" => (x as f32).to_bits() as u64,
        "Float64" => x.to_bits(),
        _ => {
            // ToInt8 ... ToUint32: the integer part, modulo 2^64 and then the width.
            if !x.is_finite() { 0 } else {
                let m = x.trunc() % 18446744073709551616.0;
                let m = if m < 0.0 { m + 18446744073709551616.0 } else { m };
                if m >= 9223372036854775808.0 { (m - 9223372036854775808.0) as u64 + 9223372036854775808 } else { m as u64 }
            }
        }
    };
    let mut p = bits.to_le_bytes()[..size].to_vec();
    if !truthy(&arg0(&args, 2)) {
        p.reverse();
    }
    b.buffer.borrow_mut()[b.offset + i..b.offset + i + size].copy_from_slice(&p);
    V::Undef
}

pub struct Sym {
    pub description: String,
}

thread_local! {
    // %Symbol.iterator%, the one well-known symbol the lowering has.
    static SYM_ITERATOR: Rc<Sym> = Rc::new(Sym { description: "Symbol.iterator".to_string() });
}

pub fn sym_iterator() -> V { V::Sym(SYM_ITERATOR.with(|x| x.clone())) }

fn is_sym_iterator(x: &V) -> bool {
    matches!(x, V::Sym(y) if SYM_ITERATOR.with(|z| Rc::ptr_eq(y, z)))
}

// Set and Map (ECMA-262 24.1, 24.2): entries in insertion order, keyed by SameValueZero. A deleted
// entry leaves a hole, so an iterator going through the entries sees what JavaScript's sees when
// the collection changes under it. An entry holds its key, so an object's address is not reused
// while it is a key.
pub struct Coll {
    pub is_map: bool,
    pub entries: Vec<Option<(V, V)>>,
    pub at: HashMap<SvzKey, usize>,
    pub size: usize,
}

#[derive(PartialEq, Eq, Hash)]
pub enum SvzKey {
    Undef,
    Null,
    Bool(bool),
    Num(u64),
    NaN,
    Str(String),
    Ref(usize),
}

fn svz_key(k: &V) -> SvzKey {
    match k {
        V::Undef => SvzKey::Undef,
        V::Null => SvzKey::Null,
        V::Bool(b) => SvzKey::Bool(*b),
        V::Num(f) => if f.is_nan() { SvzKey::NaN } else if *f == 0.0 { SvzKey::Num(0) } else { SvzKey::Num(f.to_bits()) },
        V::Str(t) => SvzKey::Str(t.to_string()),
        V::Arr(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Obj(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Fun(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Err(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Re(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Sym(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Coll(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Iter(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::Builtin(f) => SvzKey::Ref(*f as usize),
        V::Buf(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
        V::View(x) => SvzKey::Ref(Rc::as_ptr(x) as *const () as usize),
    }
}

impl Coll {
    fn find(&self, k: &V) -> Option<usize> { self.at.get(&svz_key(k)).cloned() }

    fn put(&mut self, k: V, v: V) {
        if let Some(i) = self.find(&k) {
            if let Some(e) = self.entries[i].as_mut() {
                e.1 = v;
            }
            return;
        }
        let k = match k { V::Num(f) if f == 0.0 => V::Num(0.0), other => other };
        self.at.insert(svz_key(&k), self.entries.len());
        self.entries.push(Some((k, v)));
        self.size += 1;
    }

    fn remove(&mut self, k: &V) -> bool {
        match self.at.remove(&svz_key(k)) {
            Some(i) => {
                self.entries[i] = None;
                self.size -= 1;
                true
            }
            None => false,
        }
    }
}

fn new_collection(is_map: bool, src: V) -> V {
    let mut c = Coll { is_map, entries: Vec::new(), at: HashMap::new(), size: 0 };
    if !is_nullish(&src) {
        for e in values(src) {
            if is_map {
                if !matches!(e, V::Arr(_) | V::Obj(_) | V::Coll(_)) {
                    type_error(format!("Iterator value {} is not an entry object", str_of(&e)));
                }
                c.put(idx(e.clone(), n(0.0)), idx(e, n(1.0)));
            } else {
                c.put(e.clone(), e);
            }
        }
    }
    V::Coll(Rc::new(RefCell::new(c)))
}

pub fn new_set(src: V) -> V { new_collection(false, src) }
pub fn new_map(src: V) -> V { new_collection(true, src) }

// An array, string, Set or Map iterator: what it goes through, and where it is.
pub struct Iter {
    pub src: V,
    pub kind: &'static str,
    pub at: usize,
    pub done: bool,
}

fn iter_of(src: V, kind: &'static str) -> V {
    V::Iter(Rc::new(RefCell::new(Iter { src, kind, at: 0, done: false })))
}

fn iter_step(it: &Rc<RefCell<Iter>>) -> Option<V> {
    let mut it = it.borrow_mut();
    if it.done {
        return None;
    }
    let src = it.src.clone();
    match &src {
        V::Arr(a) => {
            if it.at < a.borrow().len() {
                let i = it.at;
                it.at += 1;
                let x = a.borrow()[i].clone();
                return Some(match it.kind {
                    "keys" => n(i as f64),
                    "entries" => arr(vec![n(i as f64), x]),
                    _ => x,
                });
            }
        }
        V::Str(t) => {
            let u = units(t);
            if it.at < u.len() {
                let i = it.at;
                let w = if (0xD800..0xDC00).contains(&u[i]) && i + 1 < u.len() && (0xDC00..0xE000).contains(&u[i + 1]) { 2 } else { 1 };
                it.at += w;
                return Some(su(&u[i..i + w]));
            }
        }
        V::View(v) => {
            if it.at < v.length {
                let i = it.at;
                it.at += 1;
                let x = n(v.buffer.borrow()[v.offset + i] as f64);
                return Some(match it.kind {
                    "keys" => n(i as f64),
                    "entries" => arr(vec![n(i as f64), x]),
                    _ => x,
                });
            }
        }
        V::Coll(c) => {
            let c = c.borrow();
            while it.at < c.entries.len() {
                let e = c.entries[it.at].clone();
                it.at += 1;
                if let Some((k, v)) = e {
                    return Some(match it.kind {
                        "entries" if !c.is_map => arr(vec![v.clone(), v]),
                        "entries" => arr(vec![k, v]),
                        "values" => v,
                        _ => k,
                    });
                }
            }
        }
        _ => {}
    }
    it.done = true;
    None
}

fn iterator_of(this: V, _args: Vec<V>) -> V {
    match &this {
        V::Iter(_) => this.clone(),
        V::Arr(_) | V::Str(_) => iter_of(this.clone(), "values"),
        V::View(v) if v.typed => iter_of(this.clone(), "values"),
        V::Coll(c) => {
            let kind = if c.borrow().is_map { "entries" } else { "values" };
            iter_of(this.clone(), kind)
        }
        _ => type_error("Method [Symbol.iterator] called on an incompatible receiver".to_string()),
    }
}

fn iterator_next(this: V, _args: Vec<V>) -> V {
    match &this {
        V::Iter(it) => {
            let step = iter_step(it);
            let done = step.is_none();
            let mut o = Obj { keys: Vec::new(), vals: HashMap::new() };
            o.set("value".to_string(), step.unwrap_or(V::Undef));
            o.set("done".to_string(), V::Bool(done));
            V::Obj(Rc::new(RefCell::new(o)))
        }
        _ => type_error("next method called on an incompatible receiver".to_string()),
    }
}

// A method call: the function read from the receiver, called with it.
pub fn call_this(f: V, this: V, args: Vec<V>) -> V {
    match &f {
        V::Builtin(g) => g(this, args),
        _ => call(f, args),
    }
}

// A method call by a computed key: the function is read before the arguments are evaluated.
pub fn method(o: V, k: V) -> (V, V) { (idx(o.clone(), k), o) }

// Function.prototype.call: the first argument is the receiver. On a value that is not a function,
// its own call member, called with it.
pub fn fn_call(f: V, args: Vec<V>) -> V {
    match &f {
        V::Builtin(_) | V::Fun(_) => {
            let mut args = args;
            let this = if args.is_empty() { V::Undef } else { args.remove(0) };
            call_this(f, this, args)
        }
        _ => call_this(get(f.clone(), "call"), f, args),
    }
}

fn coll_of(o: &V, name: &str, want_map: bool) -> Rc<RefCell<Coll>> {
    match o {
        V::Coll(c) if c.borrow().is_map == want_map => c.clone(),
        _ => type_error(format!("Method {}.prototype.{} called on an incompatible receiver", if want_map { "Map" } else { "Set" }, name)),
    }
}

fn arg0(args: &[V], i: usize) -> V { args.get(i).cloned().unwrap_or(V::Undef) }

// The methods Set and Map share names with other values' own: on a Set or Map, the collection's;
// on anything else, the member it has.
pub fn m_has(o: V, args: Vec<V>) -> V {
    match &o {
        V::Coll(c) => V::Bool(c.borrow().find(&arg0(&args, 0)).is_some()),
        _ => call_this(get(o.clone(), "has"), o, args),
    }
}

pub fn m_get(o: V, args: Vec<V>) -> V {
    match &o {
        V::Coll(_) => {
            let c = coll_of(&o, "get", true);
            let c = c.borrow();
            match c.find(&arg0(&args, 0)) {
                Some(i) => c.entries[i].as_ref().map(|e| e.1.clone()).unwrap_or(V::Undef),
                None => V::Undef,
            }
        }
        _ => call_this(get(o.clone(), "get"), o, args),
    }
}

pub fn m_set(o: V, args: Vec<V>) -> V {
    match &o {
        V::Coll(_) => {
            coll_of(&o, "set", true).borrow_mut().put(arg0(&args, 0), arg0(&args, 1));
            o
        }
        _ => call_this(get(o.clone(), "set"), o, args),
    }
}

pub fn m_add(o: V, args: Vec<V>) -> V {
    match &o {
        V::Coll(_) => {
            let x = arg0(&args, 0);
            coll_of(&o, "add", false).borrow_mut().put(x.clone(), x);
            o
        }
        _ => call_this(get(o.clone(), "add"), o, args),
    }
}

pub fn m_delete(o: V, args: Vec<V>) -> V {
    match &o {
        V::Coll(c) => V::Bool(c.borrow_mut().remove(&arg0(&args, 0))),
        _ => call_this(get(o.clone(), "delete"), o, args),
    }
}

pub fn m_iter(kind: &'static str, o: V, args: Vec<V>) -> V {
    match &o {
        V::Arr(_) => iter_of(o.clone(), kind),
        V::View(v) if v.typed => iter_of(o.clone(), kind),
        V::Coll(c) => {
            let kind = if !c.borrow().is_map && kind == "keys" { "values" } else { kind };
            iter_of(o.clone(), kind)
        }
        _ => call_this(get(o.clone(), kind), o, args),
    }
}

pub struct Obj {
    pub keys: Vec<String>,
    pub vals: HashMap<String, V>,
}

// An object's keys are in ECMAScript's order (OrdinaryOwnPropertyKeys): array indexes ascending,
// then the other keys in the order they were made.
impl Obj {
    pub fn set(&mut self, k: String, v: V) {
        if !self.vals.contains_key(&k) {
            match index_key(&k) {
                Some(i) => {
                    let at = self.keys.iter().position(|x| index_key(x).map_or(true, |j| j > i)).unwrap_or(self.keys.len());
                    self.keys.insert(at, k.clone());
                }
                None => self.keys.push(k.clone()),
            }
        }
        self.vals.insert(k, v);
    }
}

fn index_key(k: &str) -> Option<u64> {
    if k.is_empty() || k.len() > 10 || (k.len() > 1 && k.starts_with('0')) || !k.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    k.parse::<u64>().ok().filter(|n| *n < 4294967295)
}

pub struct JsErr {
    pub kind: String,
    pub message: String,
}

pub struct JsThrow;

thread_local! {
    static THROWN: RefCell<Option<V>> = RefCell::new(None);
}

pub fn throw(v: V) -> ! {
    THROWN.with(|t| *t.borrow_mut() = Some(v));
    std::panic::resume_unwind(Box::new(JsThrow))
}

pub fn take_thrown(payload: Box<dyn std::any::Any + Send>) -> V {
    if payload.is::<JsThrow>() {
        return THROWN.with(|t| t.borrow_mut().take()).unwrap_or(V::Undef);
    }
    std::panic::resume_unwind(payload)
}

pub fn type_error(msg: String) -> ! {
    throw(V::Err(Rc::new(JsErr { kind: "TypeError".to_string(), message: msg })))
}

pub fn new_error(kind: &str, msg: V) -> V {
    let m = match msg {
        V::Undef => String::new(),
        other => str_of(&other),
    };
    V::Err(Rc::new(JsErr { kind: kind.to_string(), message: m }))
}

pub fn s(x: &str) -> V {
    V::Str(Rc::from(x))
}

// A string is ECMAScript's (#1313): a sequence of UTF-16 code units. A Rust str cannot hold a lone
// surrogate, so one is written as U+FDD0 (a noncharacter) followed by U+E000 + (unit - 0xD800), and
// U+FDD0 itself as two of them. The escape is one-to-one, so equality is a str's; length,
// indexes, slices and order are all in code units (units / from_units).
const LONE: char = '\u{FDD0}';

pub fn units(t: &str) -> Vec<u16> {
    if !t.contains(LONE) {
        return t.encode_utf16().collect();
    }
    let mut out = Vec::new();
    let mut cs = t.chars();
    while let Some(c) = cs.next() {
        if c == LONE {
            match cs.next() {
                Some(d) if d == LONE => out.push(0xFDD0),
                Some(d) => out.push(0xD800 + (d as u32 - 0xE000) as u16),
                None => out.push(0xFDD0),
            }
        } else {
            let mut b = [0u16; 2];
            out.extend_from_slice(c.encode_utf16(&mut b));
        }
    }
    out
}

pub fn from_units(u: &[u16]) -> String {
    let mut out = String::new();
    let mut i = 0;
    while i < u.len() {
        let c = u[i] as u32;
        if (0xD800..0xDC00).contains(&c) && i + 1 < u.len() && (0xDC00..0xE000).contains(&(u[i + 1] as u32)) {
            out.push(char::from_u32(0x10000 + ((c - 0xD800) << 10) + (u[i + 1] as u32 - 0xDC00)).unwrap());
            i += 2;
            continue;
        }
        if (0xD800..0xE000).contains(&c) {
            out.push(LONE);
            out.push(char::from_u32(0xE000 + c - 0xD800).unwrap());
        } else if c == 0xFDD0 {
            out.push(LONE);
            out.push(LONE);
        } else {
            out.push(char::from_u32(c).unwrap());
        }
        i += 1;
    }
    out
}

pub fn su(u: &[u16]) -> V {
    s(&from_units(u))
}

// cat joins two strings; a lone high surrogate meeting a lone low one makes one character.
pub fn cat(a: &str, b: &str) -> String {
    if a.contains(LONE) && b.contains(LONE) {
        let mut u = units(a);
        u.extend(units(b));
        return from_units(&u);
    }
    format!("{}{}", a, b)
}

fn cat_all(parts: &[String], sep: &str) -> String {
    let mut out = String::new();
    for (i, p) in parts.iter().enumerate() {
        if i > 0 {
            out = cat(&out, sep);
        }
        out = cat(&out, p);
    }
    out
}

pub fn n(x: f64) -> V {
    V::Num(x)
}

pub fn b(x: bool) -> V {
    V::Bool(x)
}

pub fn arr(items: Vec<V>) -> V {
    V::Arr(Rc::new(RefCell::new(items)))
}

pub fn fun(f: impl Fn(Vec<V>) -> V + 'static) -> V {
    V::Fun(Rc::new(f))
}

pub enum Entry {
    Key(String, V),
    Spread(V),
}

pub fn obj(entries: Vec<Entry>) -> V {
    let mut o = Obj { keys: Vec::new(), vals: HashMap::new() };
    for e in entries {
        match e {
            Entry::Key(k, v) => o.set(k, v),
            Entry::Spread(x) => match &x {
                V::Obj(src) => {
                    let src = src.borrow();
                    for k in &src.keys {
                        o.set(k.clone(), src.vals[k].clone());
                    }
                }
                V::Arr(a) => {
                    for (i, v) in a.borrow().iter().enumerate() {
                        o.set(i.to_string(), v.clone());
                    }
                }
                V::Str(t) => {
                    for (i, c) in units(t).iter().enumerate() {
                        o.set(i.to_string(), su(&[*c]));
                    }
                }
                _ => {}
            },
        }
    }
    V::Obj(Rc::new(RefCell::new(o)))
}

pub fn truthy(x: &V) -> bool {
    match x {
        V::Undef | V::Null => false,
        V::Bool(v) => *v,
        V::Num(f) => *f != 0.0 && !f.is_nan(),
        V::Str(t) => !t.is_empty(),
        _ => true,
    }
}

pub fn sel(c: bool, a: V, b: V) -> V {
    if c { a } else { b }
}

pub fn and(a: V, b: V) -> V {
    if truthy(&a) { b } else { a }
}

pub fn or(a: V, b: V) -> V {
    if truthy(&a) { a } else { b }
}

pub fn is_nullish(x: &V) -> bool {
    matches!(x, V::Undef | V::Null)
}

pub fn nullish(a: V, b: V) -> V {
    if is_nullish(&a) { b } else { a }
}

pub fn lazy_and(a: V, b: impl FnOnce() -> V) -> V {
    if truthy(&a) { b() } else { a }
}

pub fn lazy_or(a: V, b: impl FnOnce() -> V) -> V {
    if truthy(&a) { a } else { b() }
}

pub fn lazy_sel(c: V, a: impl FnOnce() -> V, b: impl FnOnce() -> V) -> V {
    if truthy(&c) { a() } else { b() }
}

pub fn num(x: &V) -> f64 {
    match x {
        V::Num(f) => *f,
        V::Bool(v) => if *v { 1.0 } else { 0.0 },
        V::Null => 0.0,
        V::Str(t) => {
            let t = t.trim_matches(|c: char| is_space(c as u32));
            if t.is_empty() {
                return 0.0;
            }
            if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                return i64::from_str_radix(h, 16).map(|v| v as f64).unwrap_or(f64::NAN);
            }
            match t {
                "Infinity" | "+Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                _ => {
                    if t.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) {
                        t.parse::<f64>().unwrap_or(f64::NAN)
                    } else {
                        f64::NAN
                    }
                }
            }
        }
        V::Arr(a) => {
            let a = a.borrow();
            match a.len() {
                0 => 0.0,
                1 => num(&s(&str_of(&a[0]))),
                _ => f64::NAN,
            }
        }
        _ => f64::NAN,
    }
}

pub fn num_str(f: f64) -> String {
    if f.is_nan() {
        return "NaN".to_string();
    }
    if f.is_infinite() {
        return if f > 0.0 { "Infinity".to_string() } else { "-Infinity".to_string() };
    }
    if f == 0.0 {
        return "0".to_string();
    }
    let a = f.abs();
    if a >= 1e21 || a < 1e-6 {
        let e = format!("{:e}", f);
        // JavaScript writes a positive exponent with its sign.
        return match e.find('e') {
            Some(i) if !e[i + 1..].starts_with('-') => format!("{}e+{}", &e[..i], &e[i + 1..]),
            _ => e,
        };
    }
    format!("{}", f)
}

pub fn json_quote(t: &str) -> String {
    let mut o = String::from("\"");
    let mut cs = t.chars();
    while let Some(c) = cs.next() {
        if c == LONE {
            match cs.next() {
                Some(d) if d == LONE => o.push(LONE),
                Some(d) => o.push_str(&format!("\\u{:04x}", 0xD800 + d as u32 - 0xE000)),
                None => {}
            }
            continue;
        }
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\u{8}' => o.push_str("\\b"),
            '\u{c}' => o.push_str("\\f"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

/// JSON.stringify's SerializeJSONProperty: the text, or None where JavaScript gives undefined.
pub fn json_str(x: &V) -> Option<String> {
    match x {
        V::Undef | V::Fun(_) => None,
        V::Null => Some("null".to_string()),
        V::Bool(b) => Some(b.to_string()),
        V::Num(f) => Some(if f.is_finite() { num_str(*f) } else { "null".to_string() }),
        V::Str(t) => Some(json_quote(t)),
        V::Arr(a) => Some(format!("[{}]", a.borrow().iter().map(|e| json_str(e).unwrap_or_else(|| "null".to_string())).collect::<Vec<_>>().join(","))),
        V::Obj(o) => {
            let o = o.borrow();
            Some(format!("{{{}}}", o.keys.iter().filter_map(|k| json_str(&o.vals[k]).map(|t| format!("{}:{}", json_quote(k), t))).collect::<Vec<_>>().join(",")))
        }
        V::Err(_) | V::Re(_) | V::Coll(_) | V::Iter(_) | V::Buf(_) => Some("{}".to_string()),
        V::View(v) if !v.typed => Some("{}".to_string()),
        V::View(v) => {
            let data = v.buffer.borrow();
            Some(format!("{{{}}}", (0..v.length).map(|i| format!("\"{}\":{}", i, data[v.offset + i])).collect::<Vec<_>>().join(",")))
        }
        V::Sym(_) | V::Builtin(_) => None,
    }
}

pub fn json_stringify(x: V) -> V {
    match json_str(&x) { Some(t) => s(&t), None => V::Undef }
}

pub fn str_of(x: &V) -> String {
    match x {
        V::Str(t) => t.to_string(),
        V::Null => "null".to_string(),
        V::Undef => "undefined".to_string(),
        V::Bool(v) => if *v { "true".to_string() } else { "false".to_string() },
        V::Num(f) => num_str(*f),
        V::Arr(a) => cat_all(
            &a.borrow().iter().map(|e| if is_nullish(e) { String::new() } else { str_of(e) }).collect::<Vec<_>>(),
            ",",
        ),
        V::Err(e) => if e.message.is_empty() { e.kind.clone() } else { format!("{}: {}", e.kind, e.message) },
        V::Fun(_) | V::Builtin(_) => "function () { [native code] }".to_string(),
        V::Re(r) => format!("/{}/{}", r.source, r.flags),
        V::Obj(_) => "[object Object]".to_string(),
        V::Sym(_) => type_error("Cannot convert a Symbol value to a string".to_string()),
        V::Buf(_) => "[object ArrayBuffer]".to_string(),
        V::View(v) if !v.typed => "[object DataView]".to_string(),
        V::View(v) => v.buffer.borrow()[v.offset..v.offset + v.length].iter().map(|b| b.to_string()).collect::<Vec<_>>().join(","),
        V::Coll(c) => if c.borrow().is_map { "[object Map]".to_string() } else { "[object Set]".to_string() },
        V::Iter(it) => format!("[object {} Iterator]", match &it.borrow().src {
            V::Arr(_) => "Array",
            V::Str(_) => "String",
            V::Coll(c) if c.borrow().is_map => "Map",
            _ => "Set",
        }),
    }
}

pub fn str_v(x: V) -> V {
    match x {
        V::Str(_) => x,
        other => s(&str_of(&other)),
    }
}

pub fn add(a: V, b: V) -> V {
    let stringy = |x: &V| matches!(x, V::Str(_) | V::Arr(_) | V::Obj(_) | V::Err(_) | V::Fun(_) | V::Sym(_) | V::Coll(_) | V::Iter(_) | V::Builtin(_) | V::Buf(_) | V::View(_));
    if stringy(&a) || stringy(&b) {
        return s(&cat(&str_of(&a), &str_of(&b)));
    }
    n(num(&a) + num(&b))
}

pub fn sub(a: V, b: V) -> V { n(num(&a) - num(&b)) }
pub fn mul(a: V, b: V) -> V { n(num(&a) * num(&b)) }
pub fn div(a: V, b: V) -> V { n(num(&a) / num(&b)) }

pub fn rem(a: V, b: V) -> V {
    let (x, y) = (num(&a), num(&b));
    if y == 0.0 || x.is_infinite() || x.is_nan() || y.is_nan() {
        return n(f64::NAN);
    }
    if y.is_infinite() {
        return n(x);
    }
    n(x % y)
}

pub fn pow(a: V, b: V) -> V {
    let (x, y) = (num(&a), num(&b));
    if y.is_nan() || ((x == 1.0 || x == -1.0) && y.is_infinite()) {
        return n(f64::NAN);
    }
    n(x.powf(y))
}

pub fn neg(a: V) -> V { n(-num(&a)) }

fn compare(a: &V, b: &V) -> Option<std::cmp::Ordering> {
    if let (V::Str(x), V::Str(y)) = (a, b) {
        let xs: Vec<u16> = units(x);
        let ys: Vec<u16> = units(y);
        return Some(xs.cmp(&ys));
    }
    let pa = match a { V::Arr(_) | V::Obj(_) => s(&str_of(a)), _ => a.clone() };
    let pb = match b { V::Arr(_) | V::Obj(_) => s(&str_of(b)), _ => b.clone() };
    if let (V::Str(_), V::Str(_)) = (&pa, &pb) {
        return compare(&pa, &pb);
    }
    num(&pa).partial_cmp(&num(&pb))
}

pub fn lt(a: V, b: V) -> V { B(compare(&a, &b) == Some(std::cmp::Ordering::Less)) }
pub fn gt(a: V, b: V) -> V { B(compare(&a, &b) == Some(std::cmp::Ordering::Greater)) }
pub fn le(a: V, b: V) -> V { B(matches!(compare(&a, &b), Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal))) }
pub fn ge(a: V, b: V) -> V { B(matches!(compare(&a, &b), Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal))) }

#[allow(non_snake_case)]
pub fn B(x: bool) -> V { V::Bool(x) }

pub fn seq_b(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::Num(x), V::Num(y)) => x == y,
        (V::Str(x), V::Str(y)) => x == y,
        (V::Bool(x), V::Bool(y)) => x == y,
        (V::Null, V::Null) | (V::Undef, V::Undef) => true,
        (V::Arr(x), V::Arr(y)) => Rc::ptr_eq(x, y),
        (V::Obj(x), V::Obj(y)) => Rc::ptr_eq(x, y),
        (V::Fun(x), V::Fun(y)) => Rc::ptr_eq(x, y),
        (V::Err(x), V::Err(y)) => Rc::ptr_eq(x, y),
        (V::Re(x), V::Re(y)) => Rc::ptr_eq(x, y),
        (V::Sym(x), V::Sym(y)) => Rc::ptr_eq(x, y),
        (V::Coll(x), V::Coll(y)) => Rc::ptr_eq(x, y),
        (V::Iter(x), V::Iter(y)) => Rc::ptr_eq(x, y),
        (V::Builtin(x), V::Builtin(y)) => *x as usize == *y as usize,
        (V::Buf(x), V::Buf(y)) => Rc::ptr_eq(x, y),
        (V::View(x), V::View(y)) => Rc::ptr_eq(x, y),
        _ => false,
    }
}

pub fn seq(a: V, b: V) -> V { B(seq_b(&a, &b)) }
pub fn sne(a: V, b: V) -> V { B(!seq_b(&a, &b)) }
pub fn not(a: V) -> V { B(!truthy(&a)) }
pub fn pos(a: V) -> V { n(num(&a)) }

pub fn type_of(x: V) -> V {
    s(match x {
        V::Undef => "undefined",
        V::Bool(_) => "boolean",
        V::Num(_) => "number",
        V::Str(_) => "string",
        V::Fun(_) | V::Builtin(_) => "function",
        V::Sym(_) => "symbol",
        _ => "object",
    })
}

pub fn char_len(t: &str) -> usize {
    units(t).len()
}

pub fn get(o: V, k: &str) -> V {
    match &o {
        V::Obj(v) => v.borrow().vals.get(k).cloned().unwrap_or(V::Undef),
        V::Arr(a) => {
            if k == "length" {
                return n(a.borrow().len() as f64);
            }
            match k.parse::<usize>() {
                Ok(i) if i.to_string() == k => a.borrow().get(i).cloned().unwrap_or(V::Undef),
                _ => array_prop(a, k),
            }
        }
        V::Str(t) => {
            if k == "length" {
                return n(char_len(t) as f64);
            }
            V::Undef
        }
        V::Err(e) => match k {
            "message" => s(&e.message),
            "name" => s(&e.kind),
            _ => V::Undef,
        },
        V::Iter(_) if k == "next" => V::Builtin(iterator_next),
        V::Coll(c) if k == "size" => n(c.borrow().size as f64),
        V::Buf(b) if k == "byteLength" => n(b.borrow().len() as f64),
        V::View(v) if k == "byteLength" || (k == "length" && v.typed) => n(v.length as f64),
        V::View(v) if k == "byteOffset" => n(v.offset as f64),
        V::View(v) if k == "buffer" => V::Buf(v.buffer.clone()),
        V::View(v) if v.typed && index_key(k).is_some() => idx(o.clone(), n(k.parse::<f64>().unwrap())),
        V::Null | V::Undef => type_error(format!("Cannot read properties of {} (reading '{}')", str_of(&o), k)),
        _ => V::Undef,
    }
}

pub fn idx(o: V, i: V) -> V {
    if is_sym_iterator(&i) {
        return match &o {
            V::Null | V::Undef => type_error(format!("Cannot read properties of {} (reading 'Symbol(Symbol.iterator)')", str_of(&o))),
            _ if is_iterable(&o) => V::Builtin(iterator_of),
            _ => V::Undef,
        };
    }
    match &o {
        V::View(v) if v.typed => {
            if let V::Num(f) = &i {
                let f = *f;
                if f == f.trunc() && f >= 0.0 && f < v.length as f64 {
                    return n(v.buffer.borrow()[v.offset + f as usize] as f64);
                }
                return V::Undef;
            }
            get(o.clone(), &str_of(&i))
        }
        V::Arr(a) => {
            let f = num(&i);
            if f == f.trunc() && f >= 0.0 && (f as usize) < a.borrow().len() {
                return a.borrow()[f as usize].clone();
            }
            if let V::Str(k) = &i {
                return get(o.clone(), k);
            }
            V::Undef
        }
        V::Str(t) => {
            let f = num(&i);
            if f == f.trunc() && f >= 0.0 {
                if let Some(c) = units(t).get(f as usize) {
                    return su(&[*c]);
                }
            }
            if let V::Str(k) = &i {
                return get(o.clone(), k);
            }
            V::Undef
        }
        V::Null | V::Undef => type_error(format!("Cannot read properties of {} (reading '{}')", str_of(&o), str_of(&i))),
        _ => get(o.clone(), &str_of(&i)),
    }
}

pub fn put(o: V, k: V, v: V) -> V {
    match &o {
        // A Uint8Array element: the value converted (ToUint8); outside the array, nothing is written.
        V::View(view) if view.typed => {
            let f = match &k {
                V::Num(f) => *f,
                V::Str(t) if index_key(t).is_some() => t.parse::<f64>().unwrap(),
                _ => f64::NAN,
            };
            let b = to_uint8(&v);
            if f == f.trunc() && f >= 0.0 && f < view.length as f64 {
                view.buffer.borrow_mut()[view.offset + f as usize] = b;
            }
        }
        V::Obj(x) => x.borrow_mut().set(str_of(&k), v),
        V::Arr(x) => {
            let f = num(&k);
            if f == f.trunc() && f >= 0.0 {
                let i = f as usize;
                let mut items = x.borrow_mut();
                while items.len() <= i {
                    items.push(V::Undef);
                }
                items[i] = v;
            } else if let V::Str(key) = &k {
                if key.as_ref() == "length" {
                    let len = num(&v) as usize;
                    x.borrow_mut().resize(len, V::Undef);
                }
            }
        }
        V::Null | V::Undef => type_error(format!("Cannot set properties of {} (setting '{}')", str_of(&o), str_of(&k))),
        _ => {}
    }
    o
}

pub fn values(o: V) -> Vec<V> {
    match &o {
        V::Arr(a) => a.borrow().clone(),
        // Iterating a string gives its code points: a pair is one, a lone surrogate is one.
        V::Str(t) => {
            let u = units(t);
            let mut out = Vec::new();
            let mut i = 0;
            while i < u.len() {
                let pair = (0xD800..0xDC00).contains(&u[i]) && i + 1 < u.len() && (0xDC00..0xE000).contains(&u[i + 1]);
                let w = if pair { 2 } else { 1 };
                out.push(su(&u[i..i + w]));
                i += w;
            }
            out
        }
        V::Coll(_) | V::Iter(_) | V::View(_) => {
            let it = match iterator_of(o.clone(), Vec::new()) { V::Iter(it) => it, _ => unreachable!() };
            let mut out = Vec::new();
            while let Some(x) = iter_step(&it) {
                out.push(x);
            }
            out
        }
        _ => type_error(format!("{} is not iterable", str_of(&o))),
    }
}

pub fn keys(o: V) -> Vec<V> {
    match &o {
        V::Obj(v) => v.borrow().keys.iter().map(|k| s(k)).collect(),
        V::Arr(a) => (0..a.borrow().len()).map(|i| s(&i.to_string())).collect(),
        V::Str(t) => (0..char_len(t)).map(|i| s(&i.to_string())).collect(),
        _ => Vec::new(),
    }
}

pub fn spread(parts: Vec<Vec<V>>) -> V {
    arr(parts.into_iter().flatten().collect())
}

// The named members of an array that has them: RegExp.prototype.exec's result (index, input).
// The table holds the array itself, so its address is never reused while the entry lives.
thread_local! {
    static ARRAY_PROPS: RefCell<Vec<(Rc<RefCell<Vec<V>>>, Vec<(String, V)>)>> = RefCell::new(Vec::new());
}

fn array_prop(a: &Rc<RefCell<Vec<V>>>, k: &str) -> V {
    ARRAY_PROPS.with(|t| {
        t.borrow()
            .iter()
            .find(|(x, _)| Rc::ptr_eq(x, a))
            .and_then(|(_, props)| props.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()))
            .unwrap_or(V::Undef)
    })
}

// String.prototype.padStart / padEnd: in code units, the filler repeated and cut to fit.
fn pad(x: V, len: V, fill: V, at_start: bool) -> V {
    let u = units(&str_method(&x));
    let m = num(&len);
    let m = if m.is_nan() { 0.0 } else { m };
    let f: Vec<u16> = if let V::Undef = fill { vec![b' ' as u16] } else { units(&str_of(&fill)) };
    if m <= u.len() as f64 || f.is_empty() {
        return su(&u);
    }
    let k = m as usize - u.len();
    let p: Vec<u16> = f.iter().cycle().take(k).cloned().collect();
    if at_start { su(&[p, u].concat()) } else { su(&[u, p].concat()) }
}

pub fn pad_start(x: V, len: V, fill: V) -> V { pad(x, len, fill, true) }
pub fn pad_end(x: V, len: V, fill: V) -> V { pad(x, len, fill, false) }

// Number.prototype.toFixed (ECMA-262 21.1.3.3): the exact decimal value, rounded half up on the
// magnitude, the sign put back after.
pub fn to_fixed(x: V, digits: V) -> V {
    let f = position(&digits, 0.0);
    if !(0.0..=100.0).contains(&f) {
        throw(V::Err(Rc::new(JsErr { kind: "RangeError".to_string(), message: "toFixed() digits argument must be between 0 and 100".to_string() })));
    }
    let v = num(&x);
    if v.is_nan() {
        return s("NaN");
    }
    if v.abs() >= 1e21 || v.is_infinite() {
        return s(&str_of(&x));
    }
    let d = f as usize;
    let exact = format!("{:.1100}", v.abs());
    let dot = exact.find('.').unwrap();
    let mut digits: Vec<u8> = format!("{}{}", &exact[..dot], &exact[dot + 1..dot + 1 + d]).into_bytes();
    if exact.as_bytes()[dot + 1 + d] >= b'5' {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, b'1');
                break;
            }
            i -= 1;
            if digits[i] == b'9' {
                digits[i] = b'0';
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let whole = digits.len() - d;
    let mut out = String::from_utf8(digits[..whole].to_vec()).unwrap();
    if d > 0 {
        out.push('.');
        out.push_str(std::str::from_utf8(&digits[whole..]).unwrap());
    }
    s(&(if v < 0.0 { format!("-{}", out) } else { out }))
}

// Array.prototype.sort: stable; undefined last and never passed to the comparator; without one,
// by the elements' strings in code-unit order.
pub fn sort_arr(x: V, cmp: V) -> V {
    if let V::Arr(a) = &x {
        let items: Vec<V> = a.borrow().clone();
        let holes = items.iter().filter(|e| matches!(e, V::Undef)).count();
        let mut present: Vec<V> = items.into_iter().filter(|e| !matches!(e, V::Undef)).collect();
        present.sort_by(|p, q| {
            if let V::Undef = cmp {
                units(&str_of(p)).cmp(&units(&str_of(q)))
            } else {
                let r = num(&call(cmp.clone(), vec![p.clone(), q.clone()]));
                if r < 0.0 { std::cmp::Ordering::Less } else if r > 0.0 { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Equal }
            }
        });
        present.extend(std::iter::repeat(V::Undef).take(holes));
        *a.borrow_mut() = present;
        return x.clone();
    }
    type_error("sort is not a function".to_string())
}

// RegExp.prototype.exec without lastIndex: a global one is refused when called.
pub fn exec(r: V, text: V) -> V {
    let re = match &r { V::Re(re) => re.clone(), _ => return type_error("exec is not a function".to_string()) };
    if re.global {
        return type_error("exec on a global regular expression (lastIndex) has no Rust form here".to_string());
    }
    let input = str_of(&text);
    let t: Vec<u16> = units(&input);
    match re.exec(&t, 0) {
        None => V::Null,
        Some(caps) => {
            let items: Vec<V> = caps.iter().map(|g| g.map(|(x, y)| s(&span(&t, x, y))).unwrap_or(V::Undef)).collect();
            let at = caps[0].unwrap().0;
            let rc = Rc::new(RefCell::new(items));
            ARRAY_PROPS.with(|tb| tb.borrow_mut().push((rc.clone(), vec![("index".to_string(), n(at as f64)), ("input".to_string(), s(&input))])));
            V::Arr(rc)
        }
    }
}

pub fn object_entries(x: V) -> V {
    if is_nullish(&x) {
        return type_error("Cannot convert undefined or null to object".to_string());
    }
    arr(keys(x.clone()).into_iter().map(|k| arr(vec![k.clone(), idx(x.clone(), k)])).collect())
}

pub fn array_from(x: V, f: V) -> V {
    if is_nullish(&x) {
        return type_error(format!("{} is not iterable", str_of(&x)));
    }
    let items: Vec<V> = if is_iterable(&x) {
        values(x.clone())
    } else {
        (0..to_length(&get(x.clone(), "length"))).map(|i| idx(x.clone(), n(i as f64))).collect()
    };
    if let V::Undef = f {
        return arr(items);
    }
    arr(items.into_iter().enumerate().map(|(i, e)| call(f.clone(), vec![e, n(i as f64)])).collect())
}

pub fn call(f: V, args: Vec<V>) -> V {
    match &f {
        V::Fun(g) => g(args),
        V::Builtin(g) => g(V::Undef, args),
        _ => type_error(format!("{} is not a function", str_of(&f))),
    }
}

pub fn call_detached(f: V, args: Vec<V>) -> V {
    call(f, args)
}

pub fn call_opt(f: V, args: Vec<V>) -> V {
    if is_nullish(&f) { V::Undef } else { call(f, args) }
}

pub fn get_opt(o: V, k: &str) -> V {
    if is_nullish(&o) { V::Undef } else { get(o, k) }
}

pub fn call_error(kind: &str, msg: V) -> V {
    new_error(kind, msg)
}

pub fn to_string_m(x: V, rest: Vec<V>) -> V {
    match (&x, rest.first()) {
        (V::Null | V::Undef, _) => type_error(format!("Cannot read properties of {} (reading 'toString')", str_of(&x))),
        (V::Num(f), Some(r)) if !matches!(r, V::Undef) => {
            let radix = num(r) as u32;
            if !(2..=36).contains(&radix) {
                throw(V::Err(Rc::new(JsErr { kind: "RangeError".to_string(), message: "toString() radix must be between 2 and 36".to_string() })));
            }
            s(&radix_str(*f, radix))
        }
        _ => str_v(x),
    }
}

/// A number in a radix, as JavaScript writes it: the integer part, then up to 52 fraction digits.
fn radix_str(f: f64, radix: u32) -> String {
    if f.is_nan() { return "NaN".to_string(); }
    if f.is_infinite() { return if f > 0.0 { "Infinity".to_string() } else { "-Infinity".to_string() }; }
    if radix == 10 { return num_str(f); }
    let neg = f < 0.0;
    let a = f.abs();
    let mut int = a.trunc();
    let mut frac = a - int;
    let digits: Vec<char> = "0123456789abcdefghijklmnopqrstuvwxyz".chars().collect();
    let mut ip = Vec::new();
    if int == 0.0 { ip.push('0'); }
    while int >= 1.0 {
        let d = (int % radix as f64) as usize;
        ip.push(digits[d]);
        int = (int / radix as f64).trunc();
    }
    ip.reverse();
    let mut out: String = ip.into_iter().collect();
    if frac > 0.0 {
        out.push('.');
        let mut count = 0;
        while frac > 0.0 && count < 52 {
            frac *= radix as f64;
            let d = frac.trunc() as usize;
            out.push(digits[d]);
            frac -= d as f64;
            count += 1;
        }
    }
    if neg { format!("-{}", out) } else { out }
}

pub fn platform(name: &str) -> V {
    V::Undef
}

pub fn freeze(x: V) -> V {
    x
}

pub fn idx_opt(o: V, i: V) -> V { if is_nullish(&o) { V::Undef } else { idx(o, i) } }
pub fn comma(a: V, b: V) -> V { b }
pub fn void_of(a: V) -> V { V::Undef }
pub fn template(texts: &[&str], vals: Vec<V>) -> V {
    let mut out = String::new();
    for (i, t) in texts.iter().enumerate() {
        out = cat(&out, t);
        if let Some(v) = vals.get(i) {
            out = cat(&out, &str_of(v));
        }
    }
    s(&out)
}
pub fn add_assign(a: V, b: V) -> V { add(a, b) }
pub fn sub_assign(a: V, b: V) -> V { sub(a, b) }
pub fn mul_assign(a: V, b: V) -> V { mul(a, b) }
pub fn div_assign(a: V, b: V) -> V { div(a, b) }
pub fn rem_assign(a: V, b: V) -> V { rem(a, b) }
pub fn pre_inc(a: V) -> V { n(num(&a) + 1.0) }
pub fn post_inc(a: V) -> V { n(num(&a) + 1.0) }
pub fn pre_dec(a: V) -> V { n(num(&a) - 1.0) }
pub fn post_dec(a: V) -> V { n(num(&a) - 1.0) }
pub fn put_member(o: V, k: &str, v: V) -> V { put(o, s(k), v) }
pub fn math_pow(a: V, b: V) -> V { pow(a, b) }
pub fn math_abs(x: V) -> V { n(num(&x).abs()) }
pub fn math_floor(x: V) -> V { n(num(&x).floor()) }
pub fn math_ceil(x: V) -> V { n(num(&x).ceil()) }
pub fn math_trunc(x: V) -> V { n(num(&x).trunc()) }
pub fn math_sqrt(x: V) -> V { n(num(&x).sqrt()) }
pub fn number_of(x: V) -> V { n(num(&x)) }
pub fn boolean_of(x: V) -> V { B(truthy(&x)) }
pub fn global_is_nan(x: V) -> V { B(num(&x).is_nan()) }
pub fn global_is_finite(x: V) -> V { B(num(&x).is_finite()) }

pub fn arg(args: &[V], i: usize) -> V {
    args.get(i).cloned().unwrap_or(V::Undef)
}

// prim_arg is arg for a parameter declared a primitive (#1370): the name keeps the mark.
pub fn prim_arg(args: &[V], i: usize) -> V {
    arg(args, i)
}

pub fn rest_args(args: &[V], i: usize) -> V {
    arr(args.iter().skip(i).cloned().collect())
}

pub fn has_key(k: V, o: V) -> V {
    let key = str_of(&k);
    match &o {
        V::Obj(v) => B(v.borrow().vals.contains_key(&key)),
        V::Arr(a) => {
            if key == "length" {
                return B(true);
            }
            B(matches!(key.parse::<usize>(), Ok(i) if i.to_string() == key && i < a.borrow().len()))
        }
        _ => type_error(format!("Cannot use 'in' operator to search for '{}' in {}", key, str_of(&o))),
    }
}

pub fn is_array(x: V) -> V { B(matches!(x, V::Arr(_))) }

pub fn round(x: V) -> V { n((num(&x) + 0.5).floor()) }

pub fn math_max(xs: Vec<V>) -> V {
    let mut m = f64::NEG_INFINITY;
    for x in xs {
        let f = num(&x);
        if f.is_nan() {
            return n(f64::NAN);
        }
        if f > m {
            m = f;
        }
    }
    n(m)
}

pub fn math_min(xs: Vec<V>) -> V {
    let mut m = f64::INFINITY;
    for x in xs {
        let f = num(&x);
        if f.is_nan() {
            return n(f64::NAN);
        }
        if f < m {
            m = f;
        }
    }
    n(m)
}

pub fn str_method(x: &V) -> String {
    match x {
        V::Str(t) => t.to_string(),
        V::Null | V::Undef => type_error(format!("Cannot read properties of {}", str_of(x))),
        other => str_of(other),
    }
}

fn clamp_index(i: V, len: usize, default: usize) -> usize {
    if let V::Undef = i {
        return default;
    }
    let f = num(&i).trunc();
    let f = if f.is_nan() { 0.0 } else { f };
    if f < 0.0 {
        let r = len as f64 + f;
        return if r < 0.0 { 0 } else { r as usize };
    }
    if f > len as f64 { len } else { f as usize }
}

// ToIntegerOrInfinity of an optional argument: d when absent, 0 for NaN, truncated.
fn position(x: &V, d: f64) -> f64 {
    if let V::Undef = x {
        return d;
    }
    let f = num(x);
    if f.is_nan() { 0.0 } else { f.trunc() }
}

fn clamp_f(f: f64, lo: i64, hi: i64) -> i64 {
    if f < lo as f64 { lo } else if f > hi as f64 { hi } else { f as i64 }
}

pub fn index_of(x: V, y: V, pos: V) -> V {
    match &x {
        V::Arr(a) => {
            let a = a.borrow();
            let len = a.len() as i64;
            let mut p = position(&pos, 0.0);
            if p < 0.0 {
                p += len as f64;
            }
            let from = clamp_f(p, 0, len) as usize;
            n((from..a.len()).find(|&i| seq_b(&a[i], &y)).map(|i| i as f64).unwrap_or(-1.0))
        }
        _ => {
            let t: Vec<u16> = units(&str_method(&x));
            let p: Vec<u16> = units(&str_of(&y));
            let from = clamp_f(position(&pos, 0.0), 0, t.len() as i64) as usize;
            for i in from..=t.len() {
                if t[i..].starts_with(&p) {
                    return n(i as f64);
                }
            }
            n(-1.0)
        }
    }
}

pub fn last_index_of(x: V, y: V, pos: V) -> V {
    match &x {
        V::Arr(a) => {
            let a = a.borrow();
            let len = a.len() as i64;
            let mut p = position(&pos, (len - 1) as f64);
            if p < 0.0 {
                p += len as f64;
            }
            let mut i = clamp_f(p, -1, len - 1);
            while i >= 0 {
                if seq_b(&a[i as usize], &y) {
                    return n(i as f64);
                }
                i -= 1;
            }
            n(-1.0)
        }
        _ => {
            let t: Vec<u16> = units(&str_method(&x));
            let p: Vec<u16> = units(&str_of(&y));
            let f = if let V::Undef = pos { f64::INFINITY } else { num(&pos) };
            let start = if f.is_nan() { f64::INFINITY } else { f.trunc() };
            if p.len() > t.len() {
                return n(-1.0);
            }
            let mut i = clamp_f(start, 0, (t.len() - p.len()) as i64);
            while i >= 0 {
                if t[i as usize..].starts_with(&p) {
                    return n(i as f64);
                }
                i -= 1;
            }
            n(-1.0)
        }
    }
}

pub fn includes(x: V, y: V) -> V {
    match &x {
        V::Arr(a) => B(a.borrow().iter().any(|e| seq_b(e, &y) || (matches!((e, &y), (V::Num(p), V::Num(q)) if p.is_nan() && q.is_nan())))),
        _ => {
            let (t, p) = (units(&str_method(&x)), units(&str_of(&y)));
            B(p.is_empty() || t.windows(p.len()).any(|w| w == p.as_slice()))
        }
    }
}

pub fn slice(x: V, a: V, b: V) -> V {
    match &x {
        V::Arr(items) => {
            let items = items.borrow();
            let (i, j) = (clamp_index(a, items.len(), 0), clamp_index(b, items.len(), items.len()));
            arr(if i < j { items[i..j].to_vec() } else { Vec::new() })
        }
        _ => {
            let t: Vec<u16> = units(&str_method(&x));
            let (i, j) = (clamp_index(a, t.len(), 0), clamp_index(b, t.len(), t.len()));
            if i < j { su(&t[i..j]) } else { s("") }
        }
    }
}

pub fn substring(x: V, a: V, b: V) -> V {
    let t: Vec<u16> = units(&str_method(&x));
    let clamp = |v: V, d: usize| -> usize {
        if let V::Undef = v {
            return d;
        }
        let f = num(&v);
        if f.is_nan() || f < 0.0 { 0 } else if f > t.len() as f64 { t.len() } else { f as usize }
    };
    let (mut i, mut j) = (clamp(a, 0), clamp(b, t.len()));
    if i > j {
        std::mem::swap(&mut i, &mut j);
    }
    su(&t[i..j])
}

pub fn split(x: V, sep: V) -> V {
    let t = str_method(&x);
    match sep {
        V::Undef => arr(vec![s(&t)]),
        V::Re(r) => split_re(&r, &t),
        other => {
            let (u, p) = (units(&t), units(&str_of(&other)));
            if p.is_empty() {
                return arr(u.iter().map(|c| su(&[*c])).collect());
            }
            let mut out = Vec::new();
            let (mut from, mut i) = (0, 0);
            while i + p.len() <= u.len() {
                if u[i..i + p.len()] == p[..] {
                    out.push(su(&u[from..i]));
                    i += p.len();
                    from = i;
                } else {
                    i += 1;
                }
            }
            out.push(su(&u[from..]));
            arr(out)
        }
    }
}

pub fn join(x: V, sep: V) -> V {
    let p = match sep { V::Undef => ",".to_string(), other => str_of(&other) };
    match &x {
        V::Arr(a) => s(&cat_all(
            &a.borrow().iter().map(|e| if is_nullish(e) { String::new() } else { str_of(e) }).collect::<Vec<_>>(),
            &p,
        )),
        _ => type_error("join is not a function".to_string()),
    }
}

pub fn push(x: V, items: Vec<V>) -> V {
    match &x {
        V::Arr(a) => {
            let mut a = a.borrow_mut();
            a.extend(items);
            n(a.len() as f64)
        }
        _ => type_error("push is not a function".to_string()),
    }
}

fn items_of(x: &V, method: &str) -> Vec<V> {
    match x {
        V::Arr(a) => a.borrow().clone(),
        _ => type_error(format!("{}.{} is not a function", str_of(x), method)),
    }
}

pub fn map_arr(x: V, f: V) -> V {
    let items = items_of(&x, "map");
    arr(items.into_iter().enumerate().map(|(i, e)| call(f.clone(), vec![e, n(i as f64), x.clone()])).collect())
}

pub fn filter_arr(x: V, f: V) -> V {
    let items = items_of(&x, "filter");
    let mut out = Vec::new();
    for (i, e) in items.into_iter().enumerate() {
        if truthy(&call(f.clone(), vec![e.clone(), n(i as f64), x.clone()])) {
            out.push(e);
        }
    }
    arr(out)
}

pub fn for_each_arr(x: V, f: V) -> V {
    for (i, e) in items_of(&x, "forEach").into_iter().enumerate() {
        call(f.clone(), vec![e, n(i as f64), x.clone()]);
    }
    V::Undef
}

pub fn some_arr(x: V, f: V) -> V {
    for (i, e) in items_of(&x, "some").into_iter().enumerate() {
        if truthy(&call(f.clone(), vec![e, n(i as f64), x.clone()])) {
            return B(true);
        }
    }
    B(false)
}

pub fn every_arr(x: V, f: V) -> V {
    for (i, e) in items_of(&x, "every").into_iter().enumerate() {
        if !truthy(&call(f.clone(), vec![e, n(i as f64), x.clone()])) {
            return B(false);
        }
    }
    B(true)
}

pub fn find_arr(x: V, f: V) -> V {
    for (i, e) in items_of(&x, "find").into_iter().enumerate() {
        if truthy(&call(f.clone(), vec![e.clone(), n(i as f64), x.clone()])) {
            return e;
        }
    }
    V::Undef
}

pub fn find_index_arr(x: V, f: V) -> V {
    for (i, e) in items_of(&x, "findIndex").into_iter().enumerate() {
        if truthy(&call(f.clone(), vec![e, n(i as f64), x.clone()])) {
            return n(i as f64);
        }
    }
    n(-1.0)
}

pub fn reduce_arr(x: V, rest: Vec<V>) -> V {
    let items = items_of(&x, "reduce");
    let f = rest.get(0).cloned().unwrap_or(V::Undef);
    let mut it = items.into_iter().enumerate();
    let mut acc = match rest.get(1) {
        Some(init) => init.clone(),
        None => match it.next() {
            Some((_, e)) => e,
            None => type_error("Reduce of empty array with no initial value".to_string()),
        },
    };
    for (i, e) in it {
        acc = call(f.clone(), vec![acc, e, n(i as f64), x.clone()]);
    }
    acc
}

pub fn concat(x: V, rest: Vec<V>) -> V {
    match &x {
        V::Arr(a) => {
            let mut out = a.borrow().clone();
            for r in rest {
                match &r {
                    V::Arr(b) => out.extend(b.borrow().iter().cloned()),
                    _ => out.push(r),
                }
            }
            arr(out)
        }
        _ => {
            let mut t = str_method(&x);
            for r in rest {
                t.push_str(&str_of(&r));
            }
            s(&t)
        }
    }
}

pub fn char_at(x: V, i: V) -> V {
    let t: Vec<u16> = units(&str_method(&x));
    let f = if let V::Undef = i { 0.0 } else { num(&i).trunc() };
    if f >= 0.0 && (f as usize) < t.len() { su(&t[f as usize..f as usize + 1]) } else { s("") }
}

pub fn char_code_at(x: V, i: V) -> V {
    let t: Vec<u16> = units(&str_method(&x));
    let f = if let V::Undef = i { 0.0 } else { num(&i).trunc() };
    if f >= 0.0 && (f as usize) < t.len() { n(t[f as usize] as f64) } else { n(f64::NAN) }
}

pub fn at(x: V, i: V) -> V {
    let f = num(&i).trunc();
    let f = if f.is_nan() { 0.0 } else { f };
    match &x {
        V::Arr(a) => {
            let a = a.borrow();
            let k = if f < 0.0 { a.len() as f64 + f } else { f };
            if k >= 0.0 && (k as usize) < a.len() { a[k as usize].clone() } else { V::Undef }
        }
        _ => {
            let t: Vec<u16> = units(&str_method(&x));
            let k = if f < 0.0 { t.len() as f64 + f } else { f };
            if k >= 0.0 && (k as usize) < t.len() { su(&t[k as usize..k as usize + 1]) } else { V::Undef }
        }
    }
}

pub fn pop(x: V) -> V {
    match &x {
        V::Arr(a) => a.borrow_mut().pop().unwrap_or(V::Undef),
        _ => type_error("pop is not a function".to_string()),
    }
}

pub fn shift(x: V) -> V {
    match &x {
        V::Arr(a) => {
            let mut a = a.borrow_mut();
            if a.is_empty() { V::Undef } else { a.remove(0) }
        }
        _ => type_error("shift is not a function".to_string()),
    }
}

pub fn reverse(x: V) -> V {
    match &x {
        V::Arr(a) => {
            a.borrow_mut().reverse();
            x.clone()
        }
        _ => type_error("reverse is not a function".to_string()),
    }
}

// WhiteSpace and LineTerminator, as \s (U+0085 is neither).
pub fn trim(x: V) -> V { s(str_method(&x).trim_matches(|c: char| is_space(c as u32))) }
pub fn to_upper(x: V) -> V { s(&str_method(&x).to_uppercase()) }
pub fn to_lower(x: V) -> V { s(&str_method(&x).to_lowercase()) }
pub fn starts_with(x: V, y: V) -> V { B(units(&str_method(&x)).starts_with(&units(&str_of(&y)))) }
pub fn ends_with(x: V, y: V) -> V { B(units(&str_method(&x)).ends_with(&units(&str_of(&y)))) }

pub fn replace_str(x: V, pat: V, with: V) -> V {
    if let V::Re(r) = &pat {
        return re_replace(r, str_method(&x), with);
    }
    // In code units: the index a replacer is given, and pieces that join into a surrogate pair.
    let t = units(&str_method(&x));
    let p = units(&str_of(&pat));
    let found = if p.is_empty() { Some(0) } else { t.windows(p.len()).position(|w| w == p.as_slice()) };
    match found {
        None => su(&t),
        Some(i) => {
            let mut out: Vec<u16> = t[..i].to_vec();
            match &with {
                V::Fun(_) => out.extend(units(&str_of(&call(with.clone(), vec![su(&p), n(i as f64), su(&t)])))),
                other => out.extend(expand_groups(&str_of(other), &t, &vec![Some((i, i + p.len()))])),
            }
            out.extend_from_slice(&t[i + p.len()..]);
            su(&out)
        }
    }
}

pub fn parse_int(x: V, radix: V) -> V {
    let t = str_of(&x);
    let mut t = t.trim_matches(|c: char| is_space(c as u32));
    let mut sign = 1.0;
    if let Some(r) = t.strip_prefix('-') { sign = -1.0; t = r; } else if let Some(r) = t.strip_prefix('+') { t = r; }
    let mut base = match radix { V::Undef => 0, other => num(&other) as u32 };
    if base == 0 || base == 16 {
        if let Some(r) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) { t = r; base = 16; }
    }
    if base == 0 { base = 10; }
    if !(2..=36).contains(&base) { return n(f64::NAN); }
    let mut v = 0.0;
    let mut any = false;
    for ch in t.chars() {
        match ch.to_digit(base) {
            Some(d) => { v = v * base as f64 + d as f64; any = true; }
            None => break,
        }
    }
    if any { n(sign * v) } else { n(f64::NAN) }
}

pub fn to_int32(x: &V) -> i32 {
    let f = num(x);
    if !f.is_finite() { return 0; }
    let m = f.trunc().rem_euclid(4294967296.0);
    (m as u64 as u32) as i32
}

pub fn to_uint32(x: &V) -> u32 { to_int32(x) as u32 }

pub fn band(a: V, b: V) -> V { n((to_int32(&a) & to_int32(&b)) as f64) }
pub fn bor(a: V, b: V) -> V { n((to_int32(&a) | to_int32(&b)) as f64) }
pub fn bxor(a: V, b: V) -> V { n((to_int32(&a) ^ to_int32(&b)) as f64) }
pub fn shl(a: V, b: V) -> V { n(to_int32(&a).wrapping_shl(to_uint32(&b) & 31) as f64) }
pub fn shr(a: V, b: V) -> V { n((to_int32(&a) >> (to_uint32(&b) & 31)) as f64) }
pub fn ushr(a: V, b: V) -> V { n((to_uint32(&a) >> (to_uint32(&b) & 31)) as f64) }
pub fn bnot(a: V) -> V { n((!to_int32(&a)) as f64) }

pub fn is_finite_number(x: V) -> V { B(matches!(x, V::Num(f) if f.is_finite())) }
pub fn is_integer_number(x: V) -> V { B(matches!(x, V::Num(f) if f.is_finite() && f == f.trunc())) }
pub fn is_nan_number(x: V) -> V { B(matches!(x, V::Num(f) if f.is_nan())) }

pub fn object_keys(x: V) -> V { arr(keys(x)) }

pub const NONE: V = V::Undef;

pub fn uninit() -> V {
    V::Undef
}

pub fn re_call(pattern: V, flags: V) -> V {
    re_new(pattern, flags)
}

pub fn try_catch(parts: Vec<V>) -> V {
    let body = parts.get(0).cloned().unwrap_or(V::Undef);
    let handler = parts.get(1).cloned().unwrap_or(V::Undef);
    let finalizer = parts.get(2).cloned().unwrap_or(V::Undef);
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| call(body.clone(), vec![])));
    let outcome = match outcome {
        Ok(v) => Ok(v),
        Err(payload) => {
            let thrown = take_thrown(payload);
            match &handler {
                V::Undef => Err(thrown),
                _ => std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| call(handler.clone(), vec![thrown])))
                    .map_err(take_thrown),
            }
        }
    };
    if !matches!(finalizer, V::Undef) {
        let done = call(finalizer, vec![]);
        if let V::Arr(a) = &done {
            if a.borrow().first().map(|x| seq_b(x, &n(1.0))).unwrap_or(false) {
                return done;
            }
        }
    }
    match outcome {
        Ok(v) => v,
        Err(t) => throw(t),
    }
}

pub fn fn_string() -> V { fun(|a| str_v(arg(&a, 0))) }
pub fn fn_number() -> V { fun(|a| n(num(&arg(&a, 0)))) }
pub fn fn_boolean() -> V { fun(|a| B(truthy(&arg(&a, 0)))) }
pub fn fn_parse_int() -> V { fun(|a| parse_int(arg(&a, 0), arg(&a, 1))) }

// --- Regular expressions: a backtracking matcher for JavaScript's syntax, over UTF-16 code units
// as JavaScript's is (#1313). With the u flag a surrogate pair is read as one character; indexes are
// code units either way. ---

pub struct Re {
    pub source: String,
    pub flags: String,
    pub global: bool,
    icase: bool,
    multiline: bool,
    dotall: bool,
    unicode: bool,
    node: RNode,
    groups: usize,
}

enum RNode {
    Empty,
    Char(u32),
    Any,
    Class(bool, Vec<CItem>),
    Start,
    End,
    WordB(bool),
    Group(Box<RNode>, Option<usize>),
    Look(bool, Box<RNode>),
    Backref(usize),
    Concat(Vec<RNode>),
    Alt(Vec<RNode>),
    Repeat(Box<RNode>, usize, usize, bool),
}

enum CItem {
    Range(u32, u32),
    Digit(bool),
    Word(bool),
    Space(bool),
}

// The pattern, as code units (or code points with the u flag). Syntax is read as chars; a literal
// keeps its unit, a surrogate included.
struct RParse<'a> {
    c: &'a [u32],
    i: usize,
    groups: usize,
    unicode: bool,
}

fn is_word(c: u32) -> bool {
    matches!(c, 0x30..=0x39 | 0x41..=0x5A | 0x61..=0x7A | 0x5F)
}

// WhiteSpace and LineTerminator (ECMA-262 12.2, 12.3): what \s matches.
fn is_space(c: u32) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}

fn is_line_term(c: u32) -> bool {
    matches!(c, 0x0A | 0x0D | 0x2028 | 0x2029)
}

fn pattern_chars(source: &str, unicode: bool) -> Vec<u32> {
    let u = units(source);
    if !unicode {
        return u.iter().map(|&x| x as u32).collect();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < u.len() {
        let (c, w) = code_point_at(&u, i);
        out.push(c);
        i += w;
    }
    out
}

fn code_point_at(u: &[u16], i: usize) -> (u32, usize) {
    let a = u[i];
    if (0xD800..0xDC00).contains(&a) && i + 1 < u.len() && (0xDC00..0xE000).contains(&u[i + 1]) {
        (0x10000 + (((a as u32) - 0xD800) << 10) + ((u[i + 1] as u32) - 0xDC00), 2)
    } else {
        (a as u32, 1)
    }
}

impl<'a> RParse<'a> {
    fn peek(&self) -> Option<char> {
        self.c.get(self.i).map(|&u| char::from_u32(u).unwrap_or('\u{FFFF}'))
    }
    fn raw(&self) -> u32 {
        self.c[self.i]
    }
    fn text(&self, a: usize, b: usize) -> Option<String> {
        self.c.get(a..b).map(|x| x.iter().map(|&u| char::from_u32(u).unwrap_or('\u{FFFF}')).collect())
    }
    fn alt(&mut self) -> Result<RNode, String> {
        let mut alts = vec![self.seq()?];
        while self.peek() == Some('|') {
            self.i += 1;
            alts.push(self.seq()?);
        }
        Ok(if alts.len() == 1 { alts.pop().unwrap() } else { RNode::Alt(alts) })
    }
    fn seq(&mut self) -> Result<RNode, String> {
        let mut items = Vec::new();
        while let Some(c) = self.peek() {
            if c == '|' || c == ')' {
                break;
            }
            let atom = self.atom()?;
            let atom = self.quantified(atom)?;
            items.push(atom);
        }
        Ok(if items.len() == 1 { items.pop().unwrap() } else { RNode::Concat(items) })
    }
    fn number(&mut self) -> Option<usize> {
        let start = self.i;
        while matches!(self.peek(), Some(d) if d.is_ascii_digit()) {
            self.i += 1;
        }
        if start == self.i { None } else { self.text(start, self.i).and_then(|t| t.parse().ok()) }
    }
    fn quantified(&mut self, atom: RNode) -> Result<RNode, String> {
        let (min, max) = match self.peek() {
            Some('*') => { self.i += 1; (0, usize::MAX) }
            Some('+') => { self.i += 1; (1, usize::MAX) }
            Some('?') => { self.i += 1; (0, 1) }
            Some('{') => {
                let save = self.i;
                self.i += 1;
                match self.number() {
                    None => { self.i = save; return Ok(atom); }
                    Some(lo) => {
                        let hi = if self.peek() == Some(',') {
                            self.i += 1;
                            self.number().unwrap_or(usize::MAX)
                        } else {
                            lo
                        };
                        if self.peek() != Some('}') { self.i = save; return Ok(atom); }
                        self.i += 1;
                        (lo, hi)
                    }
                }
            }
            _ => return Ok(atom),
        };
        let greedy = if self.peek() == Some('?') { self.i += 1; false } else { true };
        Ok(RNode::Repeat(Box::new(atom), min, max, greedy))
    }
    fn hex(&mut self, n: usize) -> Result<u32, String> {
        let h = self.text(self.i, self.i + n).ok_or("bad escape")?;
        self.i += n;
        u32::from_str_radix(&h, 16).map_err(|_| "bad escape".to_string())
    }
    // An escape's code unit; with the u flag, \u{...} and a \u pair are one code point.
    fn escape_char(&mut self, e: char, raw: u32) -> Result<u32, String> {
        Ok(match e {
            'n' => 0x0A,
            't' => 0x09,
            'r' => 0x0D,
            'f' => 0x0C,
            'v' => 0x0B,
            '0' => 0,
            'x' => self.hex(2)?,
            'u' if self.unicode && self.peek() == Some('{') => {
                self.i += 1;
                let start = self.i;
                while self.peek().map(|x| x != '}').unwrap_or(false) { self.i += 1; }
                let h = self.text(start, self.i).ok_or("bad escape")?;
                self.i += 1;
                u32::from_str_radix(&h, 16).map_err(|_| "bad escape")?
            }
            'u' => {
                let a = self.hex(4)?;
                if self.unicode && (0xD800..0xDC00).contains(&a) && self.text(self.i, self.i + 2).as_deref() == Some("\\u") {
                    let save = self.i;
                    self.i += 2;
                    let b = self.hex(4)?;
                    if (0xDC00..0xE000).contains(&b) {
                        return Ok(0x10000 + ((a - 0xD800) << 10) + (b - 0xDC00));
                    }
                    self.i = save;
                }
                a
            }
            _ => raw,
        })
    }
    fn atom(&mut self) -> Result<RNode, String> {
        let c = self.peek().ok_or("unexpected end")?;
        let c_raw = self.raw();
        self.i += 1;
        Ok(match c {
            '.' => RNode::Any,
            '^' => RNode::Start,
            '$' => RNode::End,
            '(' => {
                let mut capture = true;
                let mut look: Option<bool> = None;
                if self.peek() == Some('?') {
                    self.i += 1;
                    match self.peek() {
                        Some(':') => { self.i += 1; capture = false; }
                        Some('=') => { self.i += 1; look = Some(true); }
                        Some('!') => { self.i += 1; look = Some(false); }
                        Some('<') => {
                            self.i += 1;
                            while self.peek().map(|x| x != '>').unwrap_or(false) { self.i += 1; }
                            self.i += 1;
                        }
                        _ => return Err("unsupported group".to_string()),
                    }
                }
                let index = if capture && look.is_none() { self.groups += 1; Some(self.groups) } else { None };
                let inner = self.alt()?;
                if self.peek() != Some(')') { return Err("unterminated group".to_string()); }
                self.i += 1;
                match look {
                    Some(pos) => RNode::Look(pos, Box::new(inner)),
                    None => RNode::Group(Box::new(inner), index),
                }
            }
            '[' => {
                let neg = if self.peek() == Some('^') { self.i += 1; true } else { false };
                let mut items = Vec::new();
                let mut first = true;
                loop {
                    let x = self.peek().ok_or("unterminated class")?;
                    let x_raw = self.raw();
                    if x == ']' && !first { self.i += 1; break; }
                    if x == ']' { self.i += 1; break; }
                    first = false;
                    self.i += 1;
                    let lo = if x == '\\' {
                        let e = self.peek().ok_or("bad escape")?;
                        let e_raw = self.raw();
                        self.i += 1;
                        match e {
                            'd' => { items.push(CItem::Digit(true)); continue; }
                            'D' => { items.push(CItem::Digit(false)); continue; }
                            'w' => { items.push(CItem::Word(true)); continue; }
                            'W' => { items.push(CItem::Word(false)); continue; }
                            's' => { items.push(CItem::Space(true)); continue; }
                            'S' => { items.push(CItem::Space(false)); continue; }
                            'b' => 0x08,
                            other => self.escape_char(other, e_raw)?,
                        }
                    } else {
                        x_raw
                    };
                    if self.peek() == Some('-') && self.c.get(self.i + 1).map(|&y| y != ']' as u32).unwrap_or(false) {
                        self.i += 1;
                        let y = self.peek().ok_or("bad range")?;
                        let y_raw = self.raw();
                        self.i += 1;
                        let hi = if y == '\\' {
                            let e = self.peek().ok_or("bad escape")?;
                            let e_raw = self.raw();
                            self.i += 1;
                            self.escape_char(e, e_raw)?
                        } else {
                            y_raw
                        };
                        items.push(CItem::Range(lo, hi));
                    } else {
                        items.push(CItem::Range(lo, lo));
                    }
                }
                RNode::Class(neg, items)
            }
            '\\' => {
                let e = self.peek().ok_or("bad escape")?;
                let e_raw = self.raw();
                self.i += 1;
                match e {
                    'd' => RNode::Class(false, vec![CItem::Digit(true)]),
                    'D' => RNode::Class(false, vec![CItem::Digit(false)]),
                    'w' => RNode::Class(false, vec![CItem::Word(true)]),
                    'W' => RNode::Class(false, vec![CItem::Word(false)]),
                    's' => RNode::Class(false, vec![CItem::Space(true)]),
                    'S' => RNode::Class(false, vec![CItem::Space(false)]),
                    'b' => RNode::WordB(true),
                    'B' => RNode::WordB(false),
                    '1'..='9' => {
                        self.i -= 1;
                        RNode::Backref(self.number().unwrap_or(0))
                    }
                    other => RNode::Char(self.escape_char(other, e_raw)?),
                }
            }
            _ => RNode::Char(c_raw),
        })
    }
}

fn fold(c: u32) -> u32 {
    char::from_u32(c).map(|x| x.to_lowercase().next().unwrap_or(x) as u32).unwrap_or(c)
}

fn upper(c: u32) -> u32 {
    char::from_u32(c).map(|x| x.to_uppercase().next().unwrap_or(x) as u32).unwrap_or(c)
}

type Caps = Vec<Option<(usize, usize)>>;

impl Re {
    // The character at i: a code unit, or with the u flag a surrogate pair's code point.
    fn at(&self, s: &[u16], i: usize) -> Option<(u32, usize)> {
        if i >= s.len() {
            return None;
        }
        Some(if self.unicode { code_point_at(s, i) } else { (s[i] as u32, 1) })
    }

    fn class_has(&self, items: &[CItem], c: u32) -> bool {
        items.iter().any(|it| match it {
            CItem::Range(lo, hi) => {
                (*lo <= c && c <= *hi)
                    || (self.icase && {
                        let l = fold(c);
                        let u = upper(c);
                        (*lo <= l && l <= *hi) || (*lo <= u && u <= *hi)
                    })
            }
            CItem::Digit(p) => (0x30..=0x39).contains(&c) == *p,
            CItem::Word(p) => is_word(c) == *p,
            CItem::Space(p) => is_space(c) == *p,
        })
    }

    fn m(&self, n: &RNode, s: &[u16], i: usize, caps: &mut Caps, k: &mut dyn FnMut(usize, &mut Caps) -> bool) -> bool {
        match n {
            RNode::Empty => k(i, caps),
            RNode::Char(c) => match self.at(s, i) {
                Some((x, w)) => (x == *c || (self.icase && fold(x) == fold(*c))) && k(i + w, caps),
                None => false,
            },
            RNode::Any => match self.at(s, i) {
                Some((x, w)) => (self.dotall || !is_line_term(x)) && k(i + w, caps),
                None => false,
            },
            RNode::Class(neg, items) => match self.at(s, i) {
                Some((x, w)) => self.class_has(items, x) != *neg && k(i + w, caps),
                None => false,
            },
            RNode::Start => (i == 0 || (self.multiline && is_line_term(s[i - 1] as u32))) && k(i, caps),
            RNode::End => (i == s.len() || (self.multiline && is_line_term(s[i] as u32))) && k(i, caps),
            RNode::WordB(want) => {
                let a = i > 0 && is_word(s[i - 1] as u32);
                let b = i < s.len() && is_word(s[i] as u32);
                ((a != b) == *want) && k(i, caps)
            }
            RNode::Group(inner, index) => match index {
                None => self.m(inner, s, i, caps, k),
                Some(g) => {
                    let g = *g;
                    self.m(inner, s, i, caps, &mut |j, c: &mut Caps| {
                        let old = c[g];
                        c[g] = Some((i, j));
                        if k(j, c) {
                            true
                        } else {
                            c[g] = old;
                            false
                        }
                    })
                }
            },
            RNode::Look(pos, inner) => {
                let mut trial = caps.clone();
                let found = self.m(inner, s, i, &mut trial, &mut |_: usize, _: &mut Caps| true);
                if *pos {
                    if !found {
                        return false;
                    }
                    let saved = caps.clone();
                    *caps = trial;
                    if k(i, caps) {
                        true
                    } else {
                        *caps = saved;
                        false
                    }
                } else {
                    !found && k(i, caps)
                }
            }
            RNode::Backref(g) => match caps.get(*g).copied().flatten() {
                None => k(i, caps),
                Some((a, b)) => {
                    let len = b - a;
                    if i + len > s.len() {
                        return false;
                    }
                    let same = (0..len).all(|d| s[a + d] == s[i + d] || (self.icase && fold(s[a + d] as u32) == fold(s[i + d] as u32)));
                    same && k(i + len, caps)
                }
            },
            RNode::Concat(items) => self.seq(items, s, i, caps, k),
            RNode::Alt(alts) => alts.iter().any(|a| self.m(a, s, i, caps, k)),
            RNode::Repeat(inner, min, max, greedy) => self.rep(inner, *min, *max, *greedy, 0, s, i, caps, k),
        }
    }

    fn seq(&self, items: &[RNode], s: &[u16], i: usize, caps: &mut Caps, k: &mut dyn FnMut(usize, &mut Caps) -> bool) -> bool {
        match items.split_first() {
            None => k(i, caps),
            Some((first, rest)) => self.m(first, s, i, caps, &mut |j, c: &mut Caps| self.seq(rest, s, j, c, k)),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn rep(&self, inner: &RNode, min: usize, max: usize, greedy: bool, count: usize, s: &[u16], i: usize, caps: &mut Caps, k: &mut dyn FnMut(usize, &mut Caps) -> bool) -> bool {
        if count < min {
            return self.m(inner, s, i, caps, &mut |j, c: &mut Caps| self.rep(inner, min, max, greedy, count + 1, s, j, c, k));
        }
        let mut again = |caps: &mut Caps, k: &mut dyn FnMut(usize, &mut Caps) -> bool| {
            count < max && self.m(inner, s, i, caps, &mut |j, c: &mut Caps| j != i && self.rep(inner, min, max, greedy, count + 1, s, j, c, k))
        };
        if greedy {
            again(caps, k) || k(i, caps)
        } else {
            k(i, caps) || again(caps, k)
        }
    }

    /// The first match at or after from: each group's span, group 0 the whole match.
    pub fn exec(&self, s: &[u16], from: usize) -> Option<Caps> {
        for start in from..=s.len() {
            // With the u flag a match does not start inside a surrogate pair.
            if self.unicode && start > from && start < s.len() && (0xDC00..0xE000).contains(&s[start]) && (0xD800..0xDC00).contains(&s[start - 1]) {
                continue;
            }
            let mut caps: Caps = vec![None; self.groups + 1];
            let mut end = None;
            if self.m(&self.node, s, start, &mut caps, &mut |j: usize, _: &mut Caps| {
                end = Some(j);
                true
            }) {
                caps[0] = Some((start, end.unwrap_or(start)));
                return Some(caps);
            }
        }
        None
    }
}

thread_local! {
    static RE_CACHE: RefCell<HashMap<String, Rc<Re>>> = RefCell::new(HashMap::new());
}

pub fn compile_re(source: &str, flags: &str) -> Result<Rc<Re>, String> {
    let key = format!("{}/{}", source, flags);
    if let Some(r) = RE_CACHE.with(|c| c.borrow().get(&key).cloned()) {
        return Ok(r);
    }
    let unicode = flags.contains('u');
    let chars: Vec<u32> = pattern_chars(source, unicode);
    let mut p = RParse { c: &chars, i: 0, groups: 0, unicode };
    let node = if chars.is_empty() { RNode::Empty } else { p.alt()? };
    if p.i < chars.len() {
        return Err("unmatched ')'".to_string());
    }
    let r = Rc::new(Re {
        source: source.to_string(),
        flags: flags.to_string(),
        global: flags.contains('g'),
        icase: flags.contains('i'),
        multiline: flags.contains('m'),
        dotall: flags.contains('s'),
        unicode,
        node,
        groups: p.groups,
    });
    RE_CACHE.with(|c| c.borrow_mut().insert(key, r.clone()));
    Ok(r)
}

/// A regular expression literal: checked when it is lowered.
pub fn re(source: &str, flags: &str) -> V {
    V::Re(compile_re(source, flags).expect("a regular expression the lowering checked"))
}

/// new RegExp(pattern, flags): a SyntaxError for a pattern it cannot read.
pub fn re_new(pattern: V, flags: V) -> V {
    let source = match &pattern { V::Re(r) => r.source.clone(), V::Undef => "(?:)".to_string(), other => str_of(other) };
    let f = match flags { V::Undef => String::new(), other => str_of(&other) };
    match compile_re(&source, &f) {
        Ok(r) => V::Re(r),
        Err(e) => throw(V::Err(Rc::new(JsErr { kind: "SyntaxError".to_string(), message: format!("Invalid regular expression: /{}/: {}", source, e) }))),
    }
}

pub fn re_test(r: V, x: V) -> V {
    match &r {
        V::Re(re) => {
            let t: Vec<u16> = units(&str_of(&x));
            B(re.exec(&t, 0).is_some())
        }
        _ => type_error("test is not a function".to_string()),
    }
}

// String.prototype.split with a RegExp (ECMA-262 22.2.6.14): a match that is empty where the last
// piece ended does not split, and captures are spliced in.
fn split_re(r: &Re, text: &str) -> V {
    let t: Vec<u16> = units(text);
    if t.is_empty() {
        return if r.exec(&t, 0).is_some() { arr(vec![]) } else { arr(vec![s(text)]) };
    }
    let mut out = Vec::new();
    let (mut p, mut q) = (0, 0);
    while q < t.len() {
        let caps = match r.exec(&t, q) {
            Some(c) => c,
            None => break,
        };
        let (a, b) = caps[0].unwrap();
        if a >= t.len() {
            break;
        }
        if b == p {
            q = advance(r, &t, a);
            continue;
        }
        out.push(s(&span(&t, p, a)));
        for g in caps.iter().skip(1) {
            out.push(g.map(|(x, y)| s(&span(&t, x, y))).unwrap_or(V::Undef));
        }
        p = b;
        q = b;
    }
    out.push(s(&span(&t, p, t.len())));
    arr(out)
}

fn span(t: &[u16], a: usize, b: usize) -> String {
    from_units(&t[a..b])
}

// AdvanceStringIndex: past an empty match, by a code unit, or with the u flag a code point.
fn advance(r: &Re, t: &[u16], i: usize) -> usize {
    if r.unicode && i < t.len() { i + code_point_at(t, i).1 } else { i + 1 }
}

fn re_replace(r: &Re, text: String, with: V) -> V {
    let t: Vec<u16> = units(&text);
    // Built as code units, so pieces that end and begin a surrogate pair join into it.
    let mut out: Vec<u16> = Vec::new();
    let mut last = 0;
    let mut from = 0;
    while from <= t.len() {
        let caps = match r.exec(&t, from) {
            Some(c) => c,
            None => break,
        };
        let (a, b) = caps[0].unwrap();
        out.extend_from_slice(&t[last..a]);
        match &with {
            V::Fun(_) => {
                let mut args: Vec<V> = caps.iter().map(|g| g.map(|(x, y)| s(&span(&t, x, y))).unwrap_or(V::Undef)).collect();
                args.push(n(a as f64));
                args.push(s(&text));
                out.extend(units(&str_of(&call(with.clone(), args))));
            }
            other => out.extend(expand_groups(&str_of(other), &t, &caps)),
        }
        last = b;
        if !r.global {
            break;
        }
        from = if b == a { advance(r, &t, b) } else { b };
    }
    if last <= t.len() {
        out.extend_from_slice(&t[last..]);
    }
    su(&out)
}

// GetSubstitution (ECMA-262 22.1.3.19.1), in code units.
fn expand_groups(rep: &str, t: &[u16], caps: &Caps) -> Vec<u16> {
    let c: Vec<u16> = units(rep);
    let (a, b) = caps[0].unwrap();
    let groups = caps.len() - 1;
    let digit = |x: u16| (0x30..=0x39).contains(&x);
    let mut out: Vec<u16> = Vec::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == 0x24 && i + 1 < c.len() {
            let d = c[i + 1];
            match d {
                0x24 => { out.push(0x24); i += 2; continue; }
                0x26 => { out.extend_from_slice(&t[a..b]); i += 2; continue; }
                0x60 => { out.extend_from_slice(&t[..a]); i += 2; continue; }
                0x27 => { out.extend_from_slice(&t[b..]); i += 2; continue; }
                _ if digit(d) => {
                    let mut k = (d - 0x30) as usize;
                    let mut used = 1;
                    if let Some(e) = c.get(i + 2).filter(|e| digit(**e)) {
                        let kk = k * 10 + (*e - 0x30) as usize;
                        if kk >= 1 && kk <= groups { k = kk; used = 2; }
                    }
                    if k >= 1 && k <= groups {
                        if let Some((x, y)) = caps[k] { out.extend_from_slice(&t[x..y]); }
                        i += 1 + used;
                        continue;
                    }
                }
                _ => {}
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
}

pub fn match_str(x: V, r: V) -> V {
    let text = str_method(&x);
    let re = match &r {
        V::Re(re) => re.clone(),
        // A string is a pattern, as new RegExp reads it (ECMA-262 22.1.3.13).
        other => match re_new(other.clone(), V::Undef) { V::Re(re) => re, _ => unreachable!() },
    };
    let t: Vec<u16> = units(&text);
    if re.global {
        let mut all = Vec::new();
        let mut from = 0;
        while from <= t.len() {
            match re.exec(&t, from) {
                None => break,
                Some(caps) => {
                    let (a, b) = caps[0].unwrap();
                    all.push(s(&span(&t, a, b)));
                    from = if b == a { advance(&re, &t, b) } else { b };
                }
            }
        }
        return if all.is_empty() { V::Null } else { arr(all) };
    }
    // Without the g flag, exec's result: the match and its captures, with index and input.
    exec(V::Re(re), s(&text))
}
`;
