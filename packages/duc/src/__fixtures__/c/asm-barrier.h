// SPDX-License-Identifier: Apache-2.0
// An empty asm statement written in a header's macro, as ICU's U_ALIASING_BARRIER (char16ptr.h):
// a compiler barrier, no instruction.
#define YK_BARRIER(p) asm volatile("" : : "rm"(p) : "memory")

class Span {
 public:
  Span(const int *p, int n) : p_(p), n_(n) { YK_BARRIER(p_); }
  ~Span() { YK_BARRIER(p_); }
  int at(int i) const { return p_[i]; }
  int size() const { return n_; }

 private:
  const int *p_;
  int n_;
};
