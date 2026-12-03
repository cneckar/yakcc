// SPDX-License-Identifier: Apache-2.0
// Entry points over V8's object-free string pieces (#1564): src/strings/unicode-decoder.cc (the
// UTF-8, strict UTF-8 and WTF-8 decoders a string is made from), src/strings/unicode.cc (UTF-8
// values and validation, unpaired surrogates replaced, Uppercase and Letter through ICU) and
// src/strings/string-case.cc (the ASCII case conversion toLowerCase and toUpperCase try first).
// Plain C signatures, for a test to call shaved and compare with Node.
#include "src/strings/string-case.h"
#include "src/strings/unicode-decoder.h"
#include "src/strings/unicode.h"

using v8::base::Vector;
using namespace v8::internal;

template <class D>
static int decode(const uint8_t* s, int len, uint16_t* out, int* encoding) {
  Vector<const uint8_t> data(s, len);
  D decoder(data);
  if (decoder.is_invalid()) return -1;
  *encoding = decoder.is_ascii() ? 0 : decoder.is_one_byte() ? 1 : 2;
  if (decoder.is_one_byte()) {
    // (The one-byte form, as a one-byte string is made.)
    uint8_t one[256];
    decoder.Decode(one, data);
    for (int i = 0; i < decoder.utf16_length(); i++) out[i] = one[i];
  } else {
    decoder.Decode(out, data);
  }
  return decoder.utf16_length();
}

extern "C" {

/** 0: Utf8Decoder (invalid sequences replaced), 1: StrictUtf8Decoder, 2: Wtf8Decoder. */
int yk_v8_decode(int kind, const uint8_t* s, int len, uint16_t* out, int* encoding) {
  switch (kind) {
    case 0:
      return decode<Utf8Decoder>(s, len, out, encoding);
    case 1:
      return decode<StrictUtf8Decoder>(s, len, out, encoding);
    default:
      return decode<Wtf8Decoder>(s, len, out, encoding);
  }
}

/** Each value Utf8::CalculateValue reads, in turn, written to out; returns how many. */
int yk_v8_utf8_values(const uint8_t* s, int len, uint32_t* out) {
  size_t at = 0;
  int n = 0;
  while (at < static_cast<size_t>(len)) {
    size_t cursor = 0;
    out[n++] = unibrow::Utf8::CalculateValue(s + at, len - at, &cursor);
    at += cursor;
  }
  return n;
}

int yk_v8_utf8_valid(const uint8_t* s, int len) {
  return unibrow::Utf8::ValidateEncoding(s, len) ? 1 : 0;
}

int yk_v8_wtf8_valid(const uint8_t* s, int len) {
  return unibrow::Wtf8::ValidateEncoding(s, len) ? 1 : 0;
}

void yk_v8_well_formed(const uint16_t* s, uint16_t* out, int len) {
  unibrow::Utf16::ReplaceUnpairedSurrogates(s, out, len);
}

int yk_v8_is_upper(uint32_t c) { return unibrow::Uppercase::Is(c) ? 1 : 0; }

int yk_v8_is_letter(uint32_t c) { return unibrow::Letter::Is(c) ? 1 : 0; }

/** FastAsciiConvert: how far it converted; *changed whether a character changed. */
int yk_v8_ascii_case(int lower, char* dst, const char* src, int len, int* changed) {
  bool c = false;
  int r = lower ? FastAsciiConvert<true>(dst, src, len, &c)
                : FastAsciiConvert<false>(dst, src, len, &c);
  *changed = c ? 1 : 0;
  return r;
}
}
