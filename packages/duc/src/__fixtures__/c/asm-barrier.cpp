// SPDX-License-Identifier: Apache-2.0
// A constructor and destructor whose bodies are an empty asm barrier from a header's macro (#1897:
// ICU's Char16Ptr and ConstChar16Ptr, whose temporaries are now destroyed).
#include "asm-barrier.h"

static int sum(const Span &s) {
  int t = 0;
  for (int i = 0; i < s.size(); i++) t += s.at(i);
  return t;
}

extern "C" int yk_asm_barrier(int a, int b) {
  int xs[3] = {a, b, a - b};
  return sum(Span(xs, 3)) + Span(xs + 1, 2).at(1) * 2;
}
