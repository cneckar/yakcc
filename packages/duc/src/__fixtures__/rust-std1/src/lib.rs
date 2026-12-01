// SPDX-License-Identifier: Apache-2.0
//! The std crate of raise-llvm.test.ts (#1517): Vec, String, char case mapping, sort, BTreeMap
//! and format!, through std built from source.
use std::collections::BTreeMap;

fn text<'a>(p: *const u8, n: usize) -> Option<&'a str> {
    std::str::from_utf8(unsafe { std::slice::from_raw_parts(p, n) }).ok()
}

fn put(s: &str, out: *mut u8, cap: usize) -> i64 {
    if s.len() > cap {
        return -1;
    }
    unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), out, s.len()) };
    s.len() as i64
}

/// The text's distinct words, lowercased and sorted, joined by commas; -1 if not UTF-8 or too long.
#[no_mangle]
pub extern "C" fn yk_std_words(p: *const u8, n: usize, out: *mut u8, cap: usize) -> i64 {
    let Some(t) = text(p, n) else { return -1 };
    let mut ws: Vec<String> = t.split_whitespace().map(|w| w.to_lowercase()).collect();
    ws.sort();
    ws.dedup();
    put(&ws.join(","), out, cap)
}

/// Each character's count, in order: "c=n;..."; -1 if not UTF-8 or too long.
#[no_mangle]
pub extern "C" fn yk_std_counts(p: *const u8, n: usize, out: *mut u8, cap: usize) -> i64 {
    let Some(t) = text(p, n) else { return -1 };
    let mut m: BTreeMap<char, usize> = BTreeMap::new();
    for c in t.chars().filter(|c| !c.is_whitespace()) {
        *m.entry(c).or_insert(0) += 1;
    }
    let s: Vec<String> = m.iter().map(|(c, k)| format!("{c}={k}")).collect();
    put(&s.join(";"), out, cap)
}
