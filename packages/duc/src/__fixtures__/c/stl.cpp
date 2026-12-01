// SPDX-License-Identifier: Apache-2.0
// libstdc++'s containers as Node's src uses them (#1562, node_options.cc): a std::unordered_map of
// std::string to a struct, grown past its rehashes, found, erased and iterated; a
// std::shared_ptr made by std::make_shared and copied.
#include <memory>
#include <string>
#include <unordered_map>

namespace {
struct Info {
  int kind;
  long value;
};
template <typename T> struct Field {
  T v;
  virtual ~Field() = default;
};
}  // namespace

extern "C" int yk_map(int a, int b) {
  std::unordered_map<std::string, Info> m;
  m.emplace("alpha", Info{1, a});
  m["beta"] = Info{2, b};
  auto it = m.find("alpha");
  if (it != m.end()) it->second.kind = 3;
  const int n = (b & 0x7fffffff) % 40;
  for (int i = 0; i < n; i++) m.emplace("k" + std::to_string(i), Info{i, i});
  m.erase("k0");
  long s = static_cast<long>(m.size());
  for (const auto &kv : m) s += kv.second.kind * kv.second.value + static_cast<long>(kv.first.size());
  return static_cast<int>(s);
}

extern "C" int yk_shared(int a) {
  std::shared_ptr<Field<long>> f = std::make_shared<Field<long>>();
  f->v = a;
  auto g = f;
  return static_cast<int>(g->v + g.use_count());
}
