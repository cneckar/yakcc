// SPDX-License-Identifier: Apache-2.0
// Node's url binding (vendor/node/src/node_url.cc) over ada (vendor/ada), its V8 calls taken out
// (#1367, #1361 P2): each function node_url.cc's of the same name, its strings in and out as
// bytes. A URL's components are written to `comps` (node_url.cc's UpdateComponents order); a
// string result's bytes to `out` (at most `cap` of them) and its length returned, so a caller with
// too small a buffer calls again with one of that length.
#include "ada.cpp"
#include <cstdint>
#include <cstring>

namespace {
// node_url.cc's lookup_table: RFC 1738's unsafe characters, percent-encoded (as Node's).
const char *encoded(unsigned char c) {
  switch (c) {
    case '\0': return "%00";
    case '\t': return "%09";
    case '\n': return "%0A";
    case '\r': return "%0D";
    case ' ': return "%20";
    case '"': return "%22";
    case '#': return "%23";
    case '%': return "%25";
    case '?': return "%3F";
    case '[': return "%5B";
    case '\\': return "%5C";
    case ']': return "%5D";
    case '^': return "%5E";
    case '|': return "%7C";
    case '~': return "%7E";
    default: return nullptr;
  }
}

// node_url.cc's EncodePathChars.
std::string encode_path_chars(std::string_view input, bool windows) {
  std::string out = "file://";
  out.reserve(input.size() + 7);
  for (char ch : input) {
    size_t i = static_cast<size_t>(ch);
    if (i > '~') {
      out.push_back(ch);
      continue;
    }
    if (windows && ch == '\\') {
      out.push_back('/');
      continue;
    }
    const char *e = encoded(static_cast<unsigned char>(ch));
    if (e != nullptr) out.append(e);
    else out.push_back(ch);
  }
  return out;
}

int put(const std::string &s, char *out, int cap) {
  int n = static_cast<int>(s.size());
  if (n <= cap) std::memcpy(out, s.data(), s.size());
  return n;
}

void components(const ada::url_aggregator &u, uint32_t *comps) {
  const ada::url_components &c = u.get_components();
  comps[0] = c.protocol_end;
  comps[1] = c.username_end;
  comps[2] = c.host_start;
  comps[3] = c.host_end;
  comps[4] = c.port;
  comps[5] = c.pathname_start;
  comps[6] = c.search_start;
  comps[7] = c.hash_start;
  comps[8] = static_cast<uint32_t>(u.type);
}
}  // namespace

// Parse: the href (its length), -1 when the input does not parse, -2 when the base does not.
extern "C" int yk_url_parse(const char *in, int n, const char *base, int bn, char *out, int cap,
                            uint32_t *comps) {
  ada::result<ada::url_aggregator> b;
  ada::url_aggregator *bp = nullptr;
  if (bn >= 0) {
    b = ada::parse<ada::url_aggregator>(std::string_view(base, size_t(bn)));
    if (!b) return -2;
    bp = &*b;
  }
  auto u = ada::parse<ada::url_aggregator>(std::string_view(in, size_t(n)), bp);
  if (!u) return -1;
  components(*u, comps);
  return put(std::string(u->get_href()), out, cap);
}

// Update: the href after the action's setter (node_url.h's url_update_action), -1 when the href
// does not parse or the setter refuses.
extern "C" int yk_url_update(const char *href, int hn, int action, const char *value, int vn,
                             char *out, int cap, uint32_t *comps) {
  auto u = ada::parse<ada::url_aggregator>(std::string_view(href, size_t(hn)));
  if (!u) return -1;
  std::string_view v(value, size_t(vn));
  bool ok = true;
  switch (action) {
    case 0: ok = u->set_protocol(v); break;
    case 1: ok = u->set_host(v); break;
    case 2: ok = u->set_hostname(v); break;
    case 3: ok = u->set_port(v); break;
    case 4: ok = u->set_username(v); break;
    case 5: ok = u->set_password(v); break;
    case 6: ok = u->set_pathname(v); break;
    case 7: u->set_search(v); break;
    case 8: u->set_hash(v); break;
    case 9: ok = u->set_href(v); break;
    default: return -1;
  }
  if (!ok) return -1;
  components(*u, comps);
  return put(std::string(u->get_href()), out, cap);
}

// CanParse: 1 when the input parses (against the base when one is given).
extern "C" int yk_url_can_parse(const char *in, int n, const char *base, int bn) {
  std::string_view input(in, size_t(n));
  if (bn < 0) return ada::can_parse(input) ? 1 : 0;
  std::string_view b(base, size_t(bn));
  return ada::can_parse(input, &b) ? 1 : 0;
}

// PathToFileURL: the file URL's href, -1 when it does not parse, -3 when the hostname is refused.
extern "C" int yk_url_path_to_file(const char *in, int n, int windows, const char *host, int hn,
                                   char *out, int cap, uint32_t *comps) {
  auto u = ada::parse<ada::url_aggregator>(
      encode_path_chars(std::string_view(in, size_t(n)), windows != 0), nullptr);
  if (!u) return -1;
  if (windows != 0 && hn >= 0 && !u->set_hostname(std::string_view(host, size_t(hn)))) return -3;
  components(*u, comps);
  return put(std::string(u->get_href()), out, cap);
}

// DomainToASCII and DomainToUnicode: the host as ws://x's hostname takes it; empty when refused.
extern "C" int yk_url_domain(const char *in, int n, int unicode, char *out, int cap) {
  if (n == 0) return 0;
  auto u = ada::parse<ada::url>("ws://x");
  if (!u->set_hostname(std::string_view(in, size_t(n)))) return 0;
  std::string host = u->get_hostname();
  return put(unicode != 0 ? ada::idna::to_unicode(host) : host, out, cap);
}

// GetOrigin: the origin, -1 when the input does not parse.
extern "C" int yk_url_origin(const char *in, int n, char *out, int cap) {
  auto u = ada::parse<ada::url_aggregator>(std::string_view(in, size_t(n)));
  if (!u) return -1;
  return put(u->get_origin(), out, cap);
}

// Format: the href with its hash, search or credentials dropped and its host made Unicode, as
// the flags (1 hash, 2 unicode, 4 search, 8 auth) keep them.
extern "C" int yk_url_format(const char *href, int hn, int flags, char *out, int cap) {
  auto u = ada::parse<ada::url>(std::string_view(href, size_t(hn)));
  if (!u) return -1;
  if ((flags & 1) == 0) u->hash = std::nullopt;
  if ((flags & 2) != 0 && u->has_hostname()) u->host = ada::idna::to_unicode(u->get_hostname());
  if ((flags & 4) == 0) u->query = std::nullopt;
  if ((flags & 8) == 0) {
    u->username = "";
    u->password = "";
  }
  return put(u->get_href(), out, cap);
}
