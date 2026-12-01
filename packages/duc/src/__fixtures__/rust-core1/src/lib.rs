// SPDX-License-Identifier: Apache-2.0
//! The crate of raise-llvm.test.ts (#1517): its four functions reach UTF-8 validation, string
//! iteration, sorting, 128-bit arithmetic and core::fmt (through `dyn Write`), all in `core`.
#![no_std]
use core::fmt::Write;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! { loop {} }

/// The number of words of more than one character in UTF-8 text, or -1 when it isn't UTF-8.
#[no_mangle]
pub extern "C" fn yk_count_words(p: *const u8, n: usize) -> i64 {
    let s = unsafe { core::slice::from_raw_parts(p, n) };
    match core::str::from_utf8(s) {
        Ok(t) => t.split_whitespace().filter(|w| w.chars().count() > 1).count() as i64,
        Err(_) => -1,
    }
}

/// Sorts n u32s in place, descending, and returns their sum as a u64.
#[no_mangle]
pub extern "C" fn yk_sort_desc(p: *mut u32, n: usize) -> u64 {
    let s = unsafe { core::slice::from_raw_parts_mut(p, n) };
    s.sort_unstable_by(|a, b| b.cmp(a));
    s.iter().map(|&x| x as u64).sum()
}

/// (a * b) mod m in 128-bit arithmetic.
#[no_mangle]
pub extern "C" fn yk_mulmod(a: u64, b: u64, m: u64) -> u64 {
    if m == 0 { return 0; }
    ((a as u128 * b as u128) % m as u128) as u64
}

struct Buf<'a> { out: &'a mut [u8], len: usize }
impl Write for Buf<'_> {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        let b = s.as_bytes();
        if self.len + b.len() > self.out.len() { return Err(core::fmt::Error); }
        self.out[self.len..self.len + b.len()].copy_from_slice(b);
        self.len += b.len();
        Ok(())
    }
}

/// Formats "{a}:{b:x}:{c:>6.2}" into out (capacity cap); returns the length, or -1 if it doesn't fit.
#[no_mangle]
pub extern "C" fn yk_format(a: i64, b: u32, c: f64, out: *mut u8, cap: usize) -> i64 {
    let out = unsafe { core::slice::from_raw_parts_mut(out, cap) };
    let mut w = Buf { out, len: 0 };
    let dynw: &mut dyn Write = &mut w;
    match write!(dynw, "{}:{:x}:{:>6.2}", a, b, c) {
        Ok(()) => w.len as i64,
        Err(_) => -1,
    }
}
