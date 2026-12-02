// SPDX-License-Identifier: Apache-2.0
// libstdc++'s containers as Node's src uses them (#1562, node_options.cc): a
// std::unordered_map of std::string to a struct, grown past its rehashes,
// found, erased and iterated; a std::shared_ptr made by std::make_shared and
// copied; Node's OptionsParser's pattern.
#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace {
struct Info {
  int kind;
  long value;
};
template <typename T> struct Field {
  T v;
  virtual ~Field() = default;
};
} // namespace

extern "C" int yk_map(int a, int b) {
  std::unordered_map<std::string, Info> m;
  m.emplace("alpha", Info{1, a});
  m["beta"] = Info{2, b};
  auto it = m.find("alpha");
  if (it != m.end())
    it->second.kind = 3;
  const int n = (b & 0x7fffffff) % 40;
  for (int i = 0; i < n; i++)
    m.emplace("k" + std::to_string(i), Info{i, i});
  m.erase("k0");
  long s = static_cast<long>(m.size());
  for (const auto &kv : m)
    s += kv.second.kind * kv.second.value + static_cast<long>(kv.first.size());
  return static_cast<int>(s);
}

extern "C" int yk_shared(int a) {
  std::shared_ptr<Field<long>> f = std::make_shared<Field<long>>();
  f->v = a;
  auto g = f;
  return static_cast<int>(g->v + g.use_count());
}

namespace yk {
namespace parser {
enum OptionType { kBool, kInt, kString };

struct Opts {
  bool flag = false;
  long count = 0;
  std::string name;
  std::vector<std::string> list;
};

template <typename Options> class OptionsParser {
public:
  class BaseOptionField {
  public:
    virtual ~BaseOptionField() = default;
    virtual void *LookupImpl(Options *options) const = 0;
    template <typename T> inline T *Lookup(Options *options) const {
      return static_cast<T *>(LookupImpl(options));
    }
  };
  template <typename T> class SimpleOptionField : public BaseOptionField {
  public:
    explicit SimpleOptionField(T Options::*field) : field_(field) {}
    void *LookupImpl(Options *options) const override {
      return static_cast<void *>(&(options->*field_));
    }

  private:
    T Options::*field_;
  };
  struct OptionInfo {
    OptionType type;
    std::shared_ptr<BaseOptionField> field;
    std::string help_text;
    bool default_is_true = false;
  };
  struct Implication {
    OptionType type;
    std::string name;
    std::shared_ptr<BaseOptionField> target_field;
    bool target_value;
  };
  void AddOption(const char *name, bool Options::*field) {
    options_.emplace(
        name,
        OptionInfo{kBool, std::make_shared<SimpleOptionField<bool>>(field), "",
                   false});
  }
  void AddOption(const char *name, long Options::*field) {
    options_.emplace(
        name, OptionInfo{kInt, std::make_shared<SimpleOptionField<long>>(field),
                         "", false});
  }
  void AddOption(const char *name, std::string Options::*field) {
    options_.emplace(
        name,
        OptionInfo{kString,
                   std::make_shared<SimpleOptionField<std::string>>(field), "",
                   false});
  }
  void AddOption(const char *name, std::vector<std::string> Options::*field) {
    options_.emplace(
        name, OptionInfo{
                  kString,
                  std::make_shared<SimpleOptionField<std::vector<std::string>>>(
                      field),
                  "", false});
  }
  void Implies(const char *from, const char *to) {
    auto it = options_.find(to);
    if (it == options_.end())
      return;
    implications_.emplace(
        from, Implication{it->second.type, to, it->second.field, true});
  }
  std::unordered_map<std::string, OptionInfo> options_;
  std::unordered_multimap<std::string, Implication> implications_;
};

struct Opts2 {
  bool other = false;
  long level = 0;
  std::string tag;
};

class Parser2 : public OptionsParser<Opts2> {
public:
  Parser2() {
    AddOption("--other", &Opts2::other);
    AddOption("--level", &Opts2::level);
    AddOption("--tag", &Opts2::tag);
  }
};

class Parser : public OptionsParser<Opts> {
public:
  Parser() {
    AddOption("--flag", &Opts::flag);
    AddOption("--count", &Opts::count);
    AddOption("--name", &Opts::name);
    AddOption("--list", &Opts::list);
    Implies("--count", "--flag");
  }
};
} // namespace parser
} // namespace yk

// (Node's OptionsParser, node_options.h: classes nested in a class template,
// held by shared_ptr in unordered_map and unordered_multimap values, found
// through their vtables.)
extern "C" int yk_parser2(int a) {
  yk::parser::Parser2 p;
  yk::parser::Opts2 o;
  o.level = a;
  long s = 0;
  for (const auto &kv : p.options_)
    if (kv.second.type == yk::parser::kInt)
      s += *kv.second.field->template Lookup<long>(&o);
  return static_cast<int>(s + p.options_.size());
}

extern "C" int yk_parser(int a) {
  yk::parser::Parser p;
  yk::parser::Opts o;
  o.count = a;
  long s = 0;
  for (const auto &kv : p.options_) {
    s += static_cast<long>(kv.first.size()) * (kv.second.type + 1);
    if (kv.second.type == yk::parser::kInt)
      s += *kv.second.field->template Lookup<long>(&o);
  }
  auto r = p.implications_.equal_range("--count");
  for (auto i = r.first; i != r.second; ++i) {
    *i->second.target_field->template Lookup<bool>(&o) = i->second.target_value;
    s += i->second.name.size();
  }
  return static_cast<int>(s + o.flag);
}
