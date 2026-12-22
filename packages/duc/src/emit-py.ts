import { bodyPathOf, isPrefix, joinOwners, printLineForm, sidePath } from "./line-form.js";
import { ecmaScriptView } from "./ops.js";
import { loweringView } from "./ordering.js";
// SPDX-License-Identifier: Apache-2.0
/**
 * Lowering a DUC graph to Python (#1278, vision 2: the graph is lowered directly to each target).
 *
 * The graph's operations have JavaScript's meaning (TypeScript is the reference language), so the
 * lowering keeps that meaning in Python: a small prelude gives JavaScript's `+`, `/`, `%`, `===`,
 * truthiness, `typeof`, string conversion, and `undefined` (a value of its own, apart from `None`,
 * which is `null`). Member reads on records are dictionary reads that give `undefined` for a missing
 * key. Known methods of strings and arrays, and members of `Math`, map to their Python forms.
 *
 * Anything else is refused with a reason (`PyEmitError`), never guessed: an unknown method, a
 * construct the line form does not express, an opaque node.
 */
import { isPrimitiveParam, isRestParam, paramIndex, readsOwnReceiver } from "./params.js";
import { NAME_MARKER } from "./raise-rust.js";
import { regexLiteralOf } from "./regex.js";
import type { DucBranch, DucGraph, DucLoop, DucNode, NodeId, ValueId } from "./types.js";

export class PyEmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PyEmitError";
  }
}

/** JavaScript's meaning, in Python: the prelude every lowered module starts with. */
export const PY_PRELUDE = `import functools
import math
import re
import struct as _struct_mod


class _Undefined:
    __slots__ = ()

    def __repr__(self):
        return "undefined"


UNDEFINED = _Undefined()


class JsThrow(Exception):
    def __init__(self, value):
        super().__init__(value)
        self.value = value


class JsError(Exception):
    def __init__(self, message=UNDEFINED, kind="Error"):
        super().__init__(message)
        self.message = "" if message is UNDEFINED else _str(message)
        self.kind = kind


def _isnum(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _truthy(x):
    if x is None or x is UNDEFINED or x is False:
        return False
    if _isnum(x):
        return x != 0 and not (isinstance(x, float) and math.isnan(x))
    if isinstance(x, str):
        return x != ""
    return True


def _num(x):
    if isinstance(x, bool):
        return 1 if x else 0
    if x is None:
        return 0
    if _isnum(x):
        return x
    if isinstance(x, str):
        return _string_to_number(x)
    return math.nan


def _string_to_number(x):
    # StringToNumber (ECMA-262 7.1.4.1.1): JavaScript's grammar, not Python's (no "inf", "nan",
    # underscores or non-ASCII digits; 0x, 0o and 0b prefixes).
    import re
    s = x.strip(_JS_WS)
    if s == "":
        return 0
    if s[:2].lower() in ("0x", "0o", "0b"):
        base = {"x": 16, "o": 8, "b": 2}[s[1].lower()]
        body = s[2:].lower()
        if body and all(c in _DIGITS36[:base] for c in body):
            return _dbl(int(body, base))
        return math.nan
    if not re.match(r"[+-]?(?:Infinity|(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)\\Z", s):
        return math.nan
    if s.endswith("Infinity"):
        return -math.inf if s[0] == "-" else math.inf
    if s.lstrip("+-").isdigit():
        n = int(s)
        return -0.0 if n == 0 and s[0] == "-" else _dbl(n)
    return float(s)


def _numstr(x):
    if isinstance(x, int):
        if -9007199254740992 <= x <= 9007199254740992:
            return str(x)
        # Past 2^53 a double is printed by its shortest digits, as any other double is.
        x = float(x)
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    if x == 0:
        return "0"
    # Number::toString: the shortest round-trip digits, laid out as ECMA-262 says.
    sign = "-" if x < 0 else ""
    r = repr(abs(x))
    mant, _, exp = r.partition("e")
    point = mant.find(".")
    digits = mant.replace(".", "")
    n = (len(mant) if point < 0 else point) + (int(exp) if exp else 0)
    stripped = digits.lstrip("0")
    n -= len(digits) - len(stripped)
    digits = stripped.rstrip("0") or "0"
    k = len(digits)
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    es = ("+" if e >= 0 else "-") + str(abs(e))
    return sign + digits[0] + ("." + digits[1:] if k > 1 else "") + "e" + es


_ASTRAL = chr(0x10000)


def _u16(s):
    # ECMAScript's view of a string (#1313): one character per UTF-16 code unit, so a character
    # past U+FFFF is its two surrogates. length, indexes, slices and order are all in these units.
    if not s or max(s) < _ASTRAL:
        return s
    out = []
    for c in s:
        n = ord(c)
        if n < 0x10000:
            out.append(c)
        else:
            n -= 0x10000
            out.append(chr(0xD800 + (n >> 10)) + chr(0xDC00 + (n & 0x3FF)))
    return "".join(out)


def _w16(u):
    # Back from code units: a surrogate pair is one character again, a lone surrogate stays one.
    if not any(0xD800 <= ord(c) <= 0xDFFF for c in u):
        return u
    return u.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")


def _str(x):
    if isinstance(x, str):
        return x
    if x is None:
        return "null"
    if x is UNDEFINED:
        return "undefined"
    if isinstance(x, bool):
        return "true" if x else "false"
    if _isnum(x):
        return _numstr(x)
    if isinstance(x, list):
        return _w16(",".join("" if e is None or e is UNDEFINED else _str(e) for e in x))
    if isinstance(x, dict):
        return "[object Object]"
    if isinstance(x, _JsSet):
        return "[object Map]" if x.is_map else "[object Set]"
    if isinstance(x, _ArrayBuffer):
        return "[object ArrayBuffer]"
    if isinstance(x, _ByteView):
        return ",".join(str(b) for b in x.buffer.data[x.offset:x.offset + x.length]) if x.typed else "[object DataView]"
    if isinstance(x, _Iter):
        what = "Array" if isinstance(x.src, list) else "String" if isinstance(x.src, str) else "Map" if x.src.is_map else "Set"
        return "[object " + what + " Iterator]"
    return str(x)


def _dbl(r):
    # JavaScript's numbers are doubles (A5, #1313). A Python int is kept only while a double holds
    # it exactly; an exact result a double cannot hold is rounded as the double operation rounds
    # it (to nearest, ties to even), since every int operand is itself a double.
    if isinstance(r, int) and not -9007199254740992 <= r <= 9007199254740992 and float(r) != r:
        return float(r)
    return r


def _add(a, b):
    if isinstance(a, (str, list, dict)) or isinstance(b, (str, list, dict)):
        return _w16(_str(a) + _str(b))
    return _dbl(_num(a) + _num(b))


def _div(a, b):
    a, b = _num(a), _num(b)
    if b == 0:
        if a == 0 or (isinstance(a, float) and math.isnan(a)):
            return math.nan
        return math.inf if (a > 0) == (math.copysign(1, b) > 0) else -math.inf
    return a / b


def _rem(a, b):
    a, b = _num(a), _num(b)
    if b == 0 or a != a or b != b or (isinstance(a, float) and math.isinf(a)):
        return math.nan
    if isinstance(b, float) and math.isinf(b):
        return a
    if isinstance(a, int) and isinstance(b, int):
        r = abs(a) % abs(b)
        # The remainder has the dividend's sign, zero included: -4 % 2 is -0.
        if a < 0:
            return -r if r != 0 else -0.0
        return r
    return math.fmod(a, b)


def _int32(x):
    # ToInt32: truncate toward zero, then wrap to 32 bits; NaN and the infinities are 0.
    n = _num(x)
    if n != n or math.isinf(n):
        return 0
    n = int(n) & 0xFFFFFFFF
    return n - 0x100000000 if n >= 0x80000000 else n


def _uint32(x):
    return _int32(x) & 0xFFFFFFFF


def _shl(a, b):
    return _int32(_int32(a) << (_uint32(b) & 31))


def _shr(a, b):
    return _int32(a) >> (_uint32(b) & 31)


def _ushr(a, b):
    return _uint32(a) >> (_uint32(b) & 31)


def _band(a, b):
    return _int32(a) & _int32(b)


def _bor(a, b):
    return _int32(_int32(a) | _int32(b))


def _bxor(a, b):
    return _int32(_int32(a) ^ _int32(b))


def _bnot(a):
    return _int32(~_int32(a))


def _seq(a, b):
    if _isnum(a) and _isnum(b):
        return a == b
    if type(a) is not type(b):
        return False
    if isinstance(a, (str, bool)) or a is None or a is UNDEFINED:
        return a == b
    return a is b


def _typeof(x):
    if x is UNDEFINED:
        return "undefined"
    if isinstance(x, bool):
        return "boolean"
    if _isnum(x):
        return "number"
    if isinstance(x, str):
        return "string"
    if callable(x):
        return "function"
    return "object"


def _get(o, k):
    if isinstance(o, dict):
        return o.get(k, UNDEFINED)
    if isinstance(o, _Match) and k in ("index", "input"):
        return getattr(o, k)
    if isinstance(o, _Iter):
        return _NEXT_METHOD if k == "next" else UNDEFINED
    if isinstance(o, _ArrayBuffer):
        return len(o.data) if k == "byteLength" else UNDEFINED
    if isinstance(o, _ByteView):
        if k == "byteLength" or (k == "length" and o.typed):
            return o.length
        if k == "byteOffset":
            return o.offset
        if k == "buffer":
            return o.buffer
        if o.typed and _is_index_key(k):
            return _idx(o, int(k))
        return UNDEFINED
    if isinstance(o, _JsSet):
        return o.size if k == "size" else UNDEFINED
    if k == "length" and isinstance(o, str):
        return len(_u16(o))
    if k == "length" and isinstance(o, list):
        return len(o)
    if isinstance(o, JsError):
        # A caught error: its message and its name.
        return o.message if k == "message" else o.kind if k == "name" else UNDEFINED
    if o is None or o is UNDEFINED:
        raise JsError("Cannot read properties of " + _str(o) + " (reading '" + k + "')", "TypeError")
    return UNDEFINED


def _idx(o, i):
    if i is _SYM_ITERATOR:
        if o is None or o is UNDEFINED:
            raise JsError("Cannot read properties of " + _str(o) + " (reading 'Symbol(Symbol.iterator)')", "TypeError")
        return _ITERATOR_METHOD if _is_iterable(o) else UNDEFINED
    if isinstance(o, _ByteView) and o.typed:
        f = _num(i)
        if f == f and not math.isinf(f) and f == int(f) and 0 <= f < o.length:
            return o.buffer.data[o.offset + int(f)]
        return UNDEFINED if _isnum(i) else _get(o, _str(i))
    if isinstance(o, str):
        o = _u16(o)
    if isinstance(o, (list, str)):
        if _isnum(i) and i == int(i) and 0 <= int(i) < len(o):
            return o[int(i)]
        return UNDEFINED
    if isinstance(o, dict):
        return o.get(_str(i), UNDEFINED)
    if o is None or o is UNDEFINED:
        raise JsError("Cannot read properties of " + _str(o), "TypeError")
    return UNDEFINED


def _put(o, k, v):
    if isinstance(o, _ByteView) and o.typed:
        # A Uint8Array element: the value converted (ToUint8); outside the array, nothing is written.
        f = _num(k) if _isnum(k) or (isinstance(k, str) and _is_index_key(k)) else math.nan
        x = _to_uint8(v)
        if f == f and not math.isinf(f) and f == int(f) and 0 <= f < o.length:
            o.buffer.data[o.offset + int(f)] = x
        return o
    o[k] = v
    return o


def _is_index_key(k):
    return k.isascii() and k.isdigit() and (k == "0" or k[0] != "0") and int(k) < 4294967295


def _own_keys(d):
    # An object's own keys in ECMAScript's order (OrdinaryOwnPropertyKeys): array indexes
    # ascending, then the other keys in the order they were made.
    idx = [k for k in d if _is_index_key(k)]
    if not idx:
        return list(d)
    return sorted(idx, key=int) + [k for k in d if not _is_index_key(k)]


def _keys(o):
    if isinstance(o, dict):
        return _own_keys(o)
    if isinstance(o, str):
        return [str(i) for i in range(len(_u16(o)))]
    if isinstance(o, list):
        return [str(i) for i in range(len(o))]
    return []


def _values(o):
    return list(_iterate(o))


def _round(x):
    return math.floor(_num(x) + 0.5)


def _position(pos, default):
    # ToIntegerOrInfinity: NaN is 0, a fraction is truncated toward zero.
    if pos is UNDEFINED:
        return default
    p = _num(pos)
    if p != p:
        return 0
    if math.isinf(p):
        return p
    return int(p)


def _index_of(s, x=UNDEFINED, pos=UNDEFINED):
    p = _position(pos, 0)
    if isinstance(s, str):
        u = _u16(s)
        return u.find(_u16(_str(x)), int(min(max(p, 0), len(u))))
    start = int(max(len(s) + p, 0) if p < 0 else min(p, len(s)))
    for i in range(start, len(s)):
        if _seq(s[i], x):
            return i
    return -1


def _last_index_of(s, x=UNDEFINED, pos=UNDEFINED):
    if isinstance(s, str):
        s, t = _u16(s), _u16(_str(x))
        n = _num(pos) if pos is not UNDEFINED else math.nan
        p = len(s) if n != n else int(min(max(_position(pos, 0), 0), len(s)))
        return s.rfind(t, 0, min(p + len(t), len(s)))
    p = _position(pos, len(s) - 1)
    start = int(len(s) + p if p < 0 else min(p, len(s) - 1))
    for i in range(start, -1, -1):
        if _seq(s[i], x):
            return i
    return -1


def _includes(s, x=UNDEFINED):
    if isinstance(s, str):
        return _u16(_str(x)) in _u16(s)
    return any(_seq(e, x) or (isinstance(e, float) and isinstance(x, float) and math.isnan(e) and math.isnan(x)) for e in s)


def _slice(s, start=UNDEFINED, end=UNDEFINED):
    if isinstance(s, str):
        return _w16(_slice_of(_u16(s), start, end))
    return _slice_of(s, start, end)


def _slice_of(s, start, end):
    n = len(s)
    a = 0 if start is UNDEFINED else int(_num(start))
    b = n if end is UNDEFINED else int(_num(end))
    a = max(n + a, 0) if a < 0 else min(a, n)
    b = max(n + b, 0) if b < 0 else min(b, n)
    return s[a:b] if a < b else s[0:0]


def _substring(s, start=UNDEFINED, end=UNDEFINED):
    s = _u16(s)
    n = len(s)
    def clamp(x, d):
        if x is UNDEFINED:
            return d
        v = _num(x)
        if isinstance(v, float) and math.isnan(v):
            return 0
        return max(0, min(int(v), n))
    a, b = clamp(start, 0), clamp(end, n)
    return _w16(s[min(a, b):max(a, b)])


def _split(s, sep=UNDEFINED):
    if sep is UNDEFINED:
        return [s]
    return [e if e is UNDEFINED else _w16(e) for e in _split_units(_u16(s), sep)]


def _split_units(s, sep):
    if isinstance(sep, JsRegExp):
        # String.prototype.split with a RegExp (ECMA-262 22.2.6.14): a match at the current
        # position that is empty there does not split; captures are spliced in.
        r = sep.compiled
        if s == "":
            return [] if r.match(s) else [s]
        out, p, q = [], 0, 0
        while q < len(s):
            m = r.match(s, q)
            if m is None or m.end() == p:
                q += 1
                continue
            out.append(s[p:q])
            out.extend(UNDEFINED if g is None else g for g in m.groups())
            p = q = m.end()
        out.append(s[p:])
        return out
    return list(s) if sep == "" else s.split(_u16(_str(sep)))


def _join(xs, sep=","):
    sep = "," if sep is UNDEFINED else _str(sep)
    return _w16(sep.join("" if e is None or e is UNDEFINED else _str(e) for e in xs))


# WhiteSpace and LineTerminator (ECMA-262 12.2, 12.3): what trim and ToNumber strip. Python's own
# whitespace has U+0085 and U+001C to U+001F besides.
_JS_WS = "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000\\u2001\\u2002\\u2003\\u2004\\u2005\\u2006\\u2007\\u2008\\u2009\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
_DIGITS36 = "0123456789abcdefghijklmnopqrstuvwxyz"


def _parse_int(s, radix=UNDEFINED):
    # parseInt (ECMA-262 19.2.5).
    t = _str(s).strip(_JS_WS)
    sign = 1
    if t[:1] in ("-", "+"):
        sign = -1 if t[0] == "-" else 1
        t = t[1:]
    f = 0 if radix is UNDEFINED else _num(radix)
    r = 0 if f != f or math.isinf(f) else (int(f) + 2**31) % 2**32 - 2**31
    prefix = True
    if r != 0:
        if r < 2 or r > 36:
            return math.nan
        prefix = r == 16
    else:
        r = 10
    if prefix and t[:2] in ("0x", "0X"):
        t = t[2:]
        r = 16
    digits = ""
    for ch in t:
        v = _DIGITS36.find(ch.lower()) if ch.isascii() else -1
        if v < 0 or v >= r:
            break
        digits += ch
    if not digits:
        return math.nan
    n = int(digits, r)
    return -0.0 if n == 0 and sign < 0 else _dbl(sign * n)


def _parse_float(s):
    import re
    m = re.match(r"[+-]?([0-9]+\\.?[0-9]*([eE][+-]?[0-9]+)?|\\.[0-9]+([eE][+-]?[0-9]+)?|Infinity)", _str(s).lstrip(_JS_WS))
    if m is None:
        return math.nan
    t = m.group(0)
    return math.copysign(math.inf, -1 if t.startswith("-") else 1) if t.lstrip("+-") == "Infinity" else float(t)


def _isnan(x):
    x = _num(x)
    return isinstance(x, float) and math.isnan(x)


class JsRegExp:
    def __init__(self, compiled, is_global):
        self.compiled = compiled
        self.is_global = is_global


@functools.lru_cache(maxsize=None)
def _re(pattern, flags, is_global):
    import re
    # Matched over code units (_u16): no regular expression here has the u flag.
    return JsRegExp(re.compile(_u16(pattern), flags), is_global)


def _test(r, s=UNDEFINED):
    return r.compiled.search(_u16(_str(s))) is not None


def _replace(s, pattern=UNDEFINED, replacement=UNDEFINED):
    if isinstance(pattern, JsRegExp) and callable(replacement):
        # A function replacement is called with the match, its captures, the index and the text.
        u = _u16(s)
        def call(m):
            groups = [UNDEFINED if g is None else _w16(g) for g in m.groups()]
            return _u16(_str(replacement(_w16(m.group(0)), *groups, m.start(), s)))
        return _w16(pattern.compiled.sub(call, u, count=0 if pattern.is_global else 1))
    if callable(replacement):
        u, p = _u16(s), _u16(_str(pattern))
        i = u.find(p)
        if i < 0:
            return s
        return _w16(u[:i] + _u16(_str(replacement(_w16(p), i, s))) + u[i + len(p):])
    if isinstance(pattern, JsRegExp):
        import re
        rep = _str(replacement)
        # $1, $& and $$ in JavaScript's replacement text, as Python's.
        py = rep.replace("\\\\", "\\\\\\\\")
        py = re.sub(r"\\$(\\d{1,2})", r"\\\\g<\\1>", py).replace("$&", "\\\\g<0>").replace("$$", "$")
        return _w16(pattern.compiled.sub(_u16(py), _u16(s), count=0 if pattern.is_global else 1))
    return _w16(_u16(s).replace(_u16(_str(pattern)), _u16(_str(replacement)), 1))


def _push(xs, *items):
    xs.extend(items)
    return len(xs)


def _pop(xs):
    return xs.pop() if xs else UNDEFINED


def _map(xs, f):
    return [f(e, i, xs) for i, e in enumerate(list(xs))]


def _filter(xs, f):
    return [e for i, e in enumerate(list(xs)) if _truthy(f(e, i, xs))]


def _for_each(xs, f):
    for i, e in enumerate(list(xs)):
        f(e, i, xs)
    return UNDEFINED


def _some(xs, f):
    return any(_truthy(f(e, i, xs)) for i, e in enumerate(list(xs)))


def _every(xs, f):
    return all(_truthy(f(e, i, xs)) for i, e in enumerate(list(xs)))


def _find(xs, f):
    for i, e in enumerate(list(xs)):
        if _truthy(f(e, i, xs)):
            return e
    return UNDEFINED


def _find_index(xs, f):
    for i, e in enumerate(list(xs)):
        if _truthy(f(e, i, xs)):
            return i
    return -1


_NO_INIT = object()


def _reduce(xs, f, init=_NO_INIT):
    items = list(xs)
    if init is _NO_INIT:
        if not items:
            raise JsError("Reduce of empty array with no initial value", "TypeError")
        acc, start = items[0], 1
    else:
        acc, start = init, 0
    for i in range(start, len(items)):
        acc = f(acc, items[i], i, xs)
    return acc


def _max(*xs):
    # Math.max: NaN if any argument is NaN, and +0 is larger than -0.
    r = -math.inf
    for x in xs:
        n = _num(x)
        if n != n:
            return math.nan
        if n > r or (n == 0 and r == 0 and math.copysign(1, r) < 0):
            r = n
    return r


def _min(*xs):
    # Math.min: NaN if any argument is NaN, and -0 is smaller than +0.
    r = math.inf
    for x in xs:
        n = _num(x)
        if n != n:
            return math.nan
        if n < r or (n == 0 and r == 0 and math.copysign(1, n) < 0):
            r = n
    return r


def _try(body, handler, finalizer=UNDEFINED):
    # A try statement as the lifter writes it (#1276): the handler gets what the body threw (with no
    # handler, the throw goes on); the finalizer runs however that ends, and its return wins.
    # Written without a return in a finally block (PEP 765): an abrupt finalizer's return replaces
    # what the body or the handler ended with, a throw included.
    def final():
        if finalizer is UNDEFINED:
            return None
        done = finalizer()
        return done if isinstance(done, list) and len(done) > 0 and done[0] == 1 else None

    try:
        try:
            result = body()
        except JsThrow as t:
            if handler is UNDEFINED:
                raise
            result = handler(t.value)
        except JsError as e:
            if handler is UNDEFINED:
                raise
            result = handler(e)
    except BaseException:
        done = final()
        if done is not None:
            return done
        raise
    done = final()
    return result if done is None else done


# Each graph operation is a function of its own, so the lowering can be raised back (#1278).

NONE = UNDEFINED
_JS_NAN = math.nan
_JS_INF = math.inf


def _uninit():
    return UNDEFINED


def _platform(name):
    return UNDEFINED


def _unread(f):
    return None


def _sub(a, b):
    return _dbl(_num(a) - _num(b))


def _mul(a, b):
    a, b = _num(a), _num(b)
    r = a * b
    if r == 0 and isinstance(r, int) and (a < 0) != (b < 0):
        # 0 * -5 is -0 in JavaScript.
        return -0.0
    return _dbl(r)


def _pow(a, b):
    # Number::exponentiate (ECMA-262 6.1.6.1.3).
    a, b = _num(a), _num(b)
    if b != b:
        return math.nan
    if b == 0:
        return 1
    if a != a:
        return math.nan
    if isinstance(a, int) and isinstance(b, int) and b > 0 and (a == 0 or b * abs(a).bit_length() <= 1100):
        return _dbl(a ** b)
    a, b = float(a), float(b)
    if math.isinf(b) and abs(a) == 1:
        return math.nan
    try:
        return math.pow(a, b)
    except OverflowError:
        return -math.inf if a < 0 and b == int(b) and int(b) % 2 == 1 else math.inf
    except ValueError:
        if a == 0:
            # 0 to a negative power: an infinity, negative for -0 to an odd integer power.
            odd = b == int(b) and int(b) % 2 == 1
            return -math.inf if odd and math.copysign(1, a) < 0 else math.inf
        return math.nan


def _lt(a, b):
    if isinstance(a, str) and isinstance(b, str):
        return _u16(a) < _u16(b)
    return a < b


def _gt(a, b):
    if isinstance(a, str) and isinstance(b, str):
        return _u16(a) > _u16(b)
    return a > b


def _le(a, b):
    if isinstance(a, str) and isinstance(b, str):
        return _u16(a) <= _u16(b)
    return a <= b


def _ge(a, b):
    if isinstance(a, str) and isinstance(b, str):
        return _u16(a) >= _u16(b)
    return a >= b


def _sne(a, b):
    return not _seq(a, b)


def _and(a, b):
    return b if _truthy(a) else a


def _or(a, b):
    return a if _truthy(a) else b


def _is_nullish(a):
    return a is None or a is UNDEFINED


def _nullish(a, b):
    return b if _is_nullish(a) else a


def _has_key(k, o):
    # \`k in o\`: a TypeError on a value that is not an object, as in JavaScript.
    if o is None or o is UNDEFINED or isinstance(o, (bool, str)) or _isnum(o):
        raise JsError("Cannot use 'in' operator to search for '" + _str(k) + "' in " + _str(o), "TypeError")
    if isinstance(o, list):
        key = _str(k)
        return key == "length" or (key.isdigit() and (key == "0" or not key.startswith("0")) and int(key) < len(o))
    return _str(k) in o


def _idx_opt(o, i):
    return UNDEFINED if _is_nullish(o) else _idx(o, i)


def _get_opt(o, k):
    return UNDEFINED if _is_nullish(o) else _get(o, k)


def _comma(a, b):
    return b


def _not(a):
    return not _truthy(a)


def _neg(a):
    x = _num(a)
    return -0.0 if isinstance(x, int) and x == 0 else -x


def _pos(a):
    return _num(a)


def _void_of(a):
    return UNDEFINED


def _sel(c, a, b):
    return a if _truthy(c) else b


def _lazy_and(c, f):
    return f() if _truthy(c) else c


def _lazy_or(c, f):
    return c if _truthy(c) else f()


def _lazy_sel(c, f, g):
    return f() if _truthy(c) else g()


class _Symbol:
    def __init__(self, description):
        self.description = description


# %Symbol.iterator%, the one well-known symbol the lowering has.
_SYM_ITERATOR = _Symbol("Symbol.iterator")


class _Builtin:
    # A platform function that reads its receiver: called with one, or with undefined when called
    # on its own.
    def __init__(self, fn):
        self.fn = fn

    def __call__(self, *args):
        return self.fn(UNDEFINED, *args)


class _JsSet:
    # Set and Map (ECMA-262 24.1, 24.2): entries in insertion order, keyed by SameValueZero. A
    # deleted entry leaves a hole, so an iterator going through the entries sees what JavaScript's
    # sees when the collection changes under it.
    def __init__(self, is_map):
        self.is_map = is_map
        self.entries = []
        self.where = {}
        self.size = 0

    def find(self, k):
        return self.where.get(_svz_key(k))

    def put(self, k, v):
        i = self.find(k)
        if i is not None:
            self.entries[i] = (self.entries[i][0], v)
            return
        if _isnum(k) and k == 0:
            k = 0
        self.where[_svz_key(k)] = len(self.entries)
        self.entries.append((k, v))
        self.size += 1

    def remove(self, k):
        i = self.where.pop(_svz_key(k), None)
        if i is None:
            return False
        self.entries[i] = None
        self.size -= 1
        return True


def _svz_key(k):
    if isinstance(k, bool):
        return ("b", k)
    if _isnum(k):
        return ("nan",) if k != k else ("n", float(k))
    if isinstance(k, str):
        return ("s", k)
    if k is None:
        return ("null",)
    if k is UNDEFINED:
        return ("u",)
    return ("o", id(k))


def _new_collection(is_map, src=UNDEFINED):
    out = _JsSet(is_map)
    if _is_nullish(src):
        return out
    for e in _iterate(src):
        if is_map:
            if not isinstance(e, (list, dict, _JsSet)):
                raise JsError("Iterator value " + _str(e) + " is not an entry object", "TypeError")
            out.put(_idx(e, 0), _idx(e, 1))
        else:
            out.put(e, e)
    return out


def _new_set(src=UNDEFINED):
    return _new_collection(False, src)


def _new_map(src=UNDEFINED):
    return _new_collection(True, src)


class _Iter:
    # An array, string, Set or Map iterator: what it goes through, and where it is.
    def __init__(self, src, kind):
        self.src = src
        self.kind = kind
        self.at = 0
        self.done = False


def _iter_step(it):
    if it.done:
        return (True, UNDEFINED)
    o = it.src
    if isinstance(o, list):
        if it.at < len(o):
            it.at += 1
            i = it.at - 1
            return (False, i if it.kind == "keys" else [i, o[i]] if it.kind == "entries" else o[i])
    elif isinstance(o, _ByteView):
        if it.at < o.length:
            i = it.at
            it.at += 1
            x = o.buffer.data[o.offset + i]
            return (False, i if it.kind == "keys" else [i, x] if it.kind == "entries" else x)
    elif isinstance(o, str):
        u = _u16(o)
        if it.at < len(u):
            c = u[it.at]
            n = 1
            if 0xD800 <= ord(c) <= 0xDBFF and it.at + 1 < len(u) and 0xDC00 <= ord(u[it.at + 1]) <= 0xDFFF:
                n = 2
            it.at += n
            return (False, _w16("".join(u[it.at - n:it.at])))
    else:
        while it.at < len(o.entries):
            e = o.entries[it.at]
            it.at += 1
            if e is not None:
                if it.kind == "entries" and not o.is_map:
                    return (False, [e[1], e[1]])
                if it.kind == "entries":
                    return (False, [e[0], e[1]])
                return (False, e[1] if it.kind == "values" else e[0])
    it.done = True
    return (True, UNDEFINED)


def _iterate(o):
    # The values iterating o gives, for the iterables the lowering has.
    if isinstance(o, _Iter):
        it = o
    elif isinstance(o, (list, str)) or (isinstance(o, _ByteView) and o.typed):
        it = _Iter(o, "values")
    elif isinstance(o, _JsSet):
        it = _Iter(o, "entries" if o.is_map else "values")
    else:
        raise JsError(_str(o) + " is not iterable", "TypeError")
    while True:
        done, v = _iter_step(it)
        if done:
            return
        yield v


def _iterator_of(this, *args):
    if isinstance(this, _Iter):
        return this
    if isinstance(this, (list, str)) or (isinstance(this, _ByteView) and this.typed):
        return _Iter(this, "values")
    if isinstance(this, _JsSet):
        return _Iter(this, "entries" if this.is_map else "values")
    raise JsError("Method [Symbol.iterator] called on an incompatible receiver", "TypeError")


def _iterator_next(this, *args):
    if not isinstance(this, _Iter):
        raise JsError("next method called on an incompatible receiver", "TypeError")
    done, v = _iter_step(this)
    return {"value": v, "done": done}


_ITERATOR_METHOD = _Builtin(_iterator_of)
_NEXT_METHOD = _Builtin(_iterator_next)


def _call_this(f, this, *args):
    # A method call: the function read from the receiver, called with it.
    if isinstance(f, _Builtin):
        return f.fn(this, *args)
    if not callable(f) or isinstance(f, (JsError, JsRegExp)):
        raise JsError(_str(f) + " is not a function", "TypeError")
    return f(*args)


def _method(o, k):
    return (_idx(o, k), o)


def _fn_call(f, *args):
    # Function.prototype.call: the first argument is the receiver. On a value that is not a function,
    # its own call member, called with it.
    if isinstance(f, _Builtin) or (callable(f) and not isinstance(f, (JsError, JsRegExp))):
        return _call_this(f, args[0] if args else UNDEFINED, *args[1:])
    return _call_this(_get(f, "call"), f, *args)


def _collection(o, name, want_map):
    if not isinstance(o, _JsSet) or o.is_map != want_map:
        raise JsError("Method " + ("Map" if want_map else "Set") + ".prototype." + name + " called on an incompatible receiver", "TypeError")
    return o


def _member_call(o, name, fallback, *args):
    # A method whose name Set and Map share with other values: on a Set or Map, the collection's;
    # on anything else, the member it has.
    if isinstance(o, _JsSet):
        return fallback(o, *args)
    return _call_this(_get(o, name), o, *args)


def _m_has(o, k=UNDEFINED):
    return _member_call(o, "has", lambda c, x=UNDEFINED: c.find(x) is not None, k)


def _m_get(o, k=UNDEFINED):
    def get(c, x=UNDEFINED):
        _collection(c, "get", True)
        i = c.find(x)
        return UNDEFINED if i is None else c.entries[i][1]
    return _member_call(o, "get", get, k)


def _m_set(o, k=UNDEFINED, v=UNDEFINED):
    def put(c, x=UNDEFINED, y=UNDEFINED):
        _collection(c, "set", True).put(x, y)
        return c
    return _member_call(o, "set", put, k, v)


def _m_add(o, k=UNDEFINED):
    def add(c, x=UNDEFINED):
        _collection(c, "add", False).put(x, x)
        return c
    return _member_call(o, "add", add, k)


def _m_iter(kind):
    def method(o, *args):
        if isinstance(o, (list, _JsSet)) or (isinstance(o, _ByteView) and o.typed):
            # A Set's keys are its values, and its entries are [value, value].
            k = kind if not (isinstance(o, _JsSet) and not o.is_map and kind == "keys") else "values"
            return _Iter(o, k)
        return _call_this(_get(o, kind), o, *args)
    return method


_m_keys = _m_iter("keys")
_m_values = _m_iter("values")
_m_entries = _m_iter("entries")


def _m_delete(o, k=UNDEFINED):
    return _member_call(o, "delete", lambda c, x=UNDEFINED: c.remove(x), k)


class _ArrayBuffer:
    def __init__(self, n):
        self.data = bytearray(n)


class _ByteView:
    # A DataView, or a Uint8Array: a window on an ArrayBuffer.
    def __init__(self, buffer, offset, length, typed):
        self.buffer = buffer
        self.offset = offset
        self.length = length
        self.typed = typed


def _to_index(v, message):
    # ToIndex (ECMA-262 7.1.22).
    if v is UNDEFINED:
        return 0
    i = _position(v, 0)
    if i < 0 or i > 9007199254740991:
        raise JsError(message, "RangeError")
    return int(i)


def _new_array_buffer(n=UNDEFINED):
    return _ArrayBuffer(_to_index(n, "Invalid array buffer length"))


def _new_data_view(buf=UNDEFINED, off=UNDEFINED, length=UNDEFINED):
    if not isinstance(buf, _ArrayBuffer):
        raise JsError("First argument to DataView constructor must be an ArrayBuffer", "TypeError")
    o = _to_index(off, "Start offset " + _str(off) + " is outside the bounds of the buffer")
    size = len(buf.data)
    if o > size:
        raise JsError("Start offset " + str(o) + " is outside the bounds of the buffer", "RangeError")
    n = size - o if length is UNDEFINED else _to_index(length, "Invalid DataView length " + _str(length))
    if o + n > size:
        raise JsError("Invalid DataView length " + _str(length), "RangeError")
    return _ByteView(buf, o, n, False)


def _to_uint8(x):
    f = _num(x)
    if f != f or math.isinf(f):
        return 0
    return int(f) % 256


def _new_uint8_array(src=UNDEFINED, off=UNDEFINED, length=UNDEFINED):
    if isinstance(src, _ArrayBuffer):
        o = _to_index(off, "Start offset " + _str(off) + " is outside the bounds of the buffer")
        size = len(src.data)
        if o > size:
            raise JsError("Start offset " + str(o) + " is outside the bounds of the buffer", "RangeError")
        n = size - o if length is UNDEFINED else _to_index(length, "Invalid typed array length: " + _str(length))
        if o + n > size:
            raise JsError("Invalid typed array length: " + str(n), "RangeError")
        return _ByteView(src, o, n, True)
    if src is UNDEFINED or src is None or isinstance(src, (bool, str)) or _isnum(src):
        n = 0 if src is UNDEFINED or src is None else _to_index(src, "Invalid typed array length: " + _str(src))
        return _ByteView(_ArrayBuffer(n), 0, n, True)
    items = _values(src) if _is_iterable(src) else [_idx(src, i) for i in range(_to_length(_get(src, "length")))]
    out = _ByteView(_ArrayBuffer(len(items)), 0, len(items), True)
    for i, e in enumerate(items):
        out.buffer.data[i] = _to_uint8(e)
    return out


def _to_length(x):
    f = _position(x, 0)
    return 0 if f <= 0 else int(min(f, 9007199254740991))


def _is_iterable(x):
    return isinstance(x, (list, str, _JsSet, _Iter)) or (isinstance(x, _ByteView) and x.typed)


_VIEW_FORMATS = {
    "Int8": ("b", 1), "Uint8": ("B", 1), "Int16": ("h", 2), "Uint16": ("H", 2),
    "Int32": ("i", 4), "Uint32": ("I", 4), "Float32": ("f", 4), "Float64": ("d", 8),
}


def _view_of(v, name):
    if not isinstance(v, _ByteView) or v.typed:
        raise JsError("Method DataView.prototype." + name + " called on incompatible receiver " + _str(v), "TypeError")
    return v


def _view_get(kind):
    def get(v, at=UNDEFINED, little=False):
        fmt, size = _VIEW_FORMATS[kind]
        v = _view_of(v, "get" + kind)
        i = _to_index(at, "Offset is outside the bounds of the DataView")
        if i + size > v.length:
            raise JsError("Offset is outside the bounds of the DataView", "RangeError")
        start = v.offset + i
        x = _struct_mod.unpack(("<" if _truthy(little) else ">") + fmt, bytes(v.buffer.data[start:start + size]))[0]
        return float(x) if fmt in "fd" else x
    return get


def _view_set(kind):
    def put(v, at=UNDEFINED, value=UNDEFINED, little=False):
        fmt, size = _VIEW_FORMATS[kind]
        v = _view_of(v, "set" + kind)
        i = _to_index(at, "Offset is outside the bounds of the DataView")
        x = _num(value)
        if i + size > v.length:
            raise JsError("Offset is outside the bounds of the DataView", "RangeError")
        order = "<" if _truthy(little) else ">"
        if fmt == "d":
            raw = _struct_mod.pack(order + "d", x)
        elif fmt == "f":
            try:
                raw = _struct_mod.pack(order + "f", x)
            except OverflowError:
                # The value rounds past the largest float32: it is an infinity.
                raw = _struct_mod.pack(order + "f", math.copysign(math.inf, x))
        else:
            n = 0 if x != x or math.isinf(x) else int(x) % (1 << (8 * size))
            raw = n.to_bytes(size, "little" if order == "<" else "big")
        start = v.offset + i
        v.buffer.data[start:start + size] = raw
        return UNDEFINED
    return put


def _call(f, *args):
    return f(*args)


def _call_detached(f, *args):
    return f(*args)


def _call_opt(f, *args):
    return UNDEFINED if _is_nullish(f) else f(*args)


def _new_error(kind, message=UNDEFINED):
    return JsError(message, kind)


def _call_error(kind, message=UNDEFINED):
    return JsError(message, kind)


def _throw(x):
    if isinstance(x, JsError):
        raise x
    raise JsThrow(x)


def _trim(s):
    return s.strip(_JS_WS)


def _trim_start(s):
    return s.lstrip(_JS_WS)


def _trim_end(s):
    return s.rstrip(_JS_WS)


def _to_upper(s):
    return s.upper()


def _to_lower(s):
    return s.lower()


def _starts_with(s, x=""):
    return _u16(s).startswith(_u16(_str(x)))


def _ends_with(s, x=""):
    return _u16(s).endswith(_u16(_str(x)))


def _repeat(s, n=0):
    return _w16(s * int(_num(n)))


def _char_at(s, i=0):
    return _str(_idx(s, i)).replace("undefined", "")


def _char_code_at(s, i=0):
    u, n = _u16(s), _position(i, 0)
    return ord(u[int(n)]) if 0 <= n < len(u) else math.nan


def _concat(s, *xs):
    return _w16(s + "".join(_str(x) for x in xs))


def _pad(s, n, fill, at_start):
    # String.prototype.padStart / padEnd: in code units, the filler repeated and cut to fit.
    u, m = _u16(s), _num(n)
    m = 0 if m != m else m
    f = " " if fill is UNDEFINED else _u16(_str(fill))
    if m <= len(u) or f == "":
        return s
    k = int(m) - len(u)
    pad = (f * (k // len(f) + 1))[:k]
    return _w16(pad + u if at_start else u + pad)


def _pad_start(s, n=UNDEFINED, fill=UNDEFINED):
    return _pad(s, n, fill, True)


def _pad_end(s, n=UNDEFINED, fill=UNDEFINED):
    return _pad(s, n, fill, False)


def _to_fixed(x, digits=UNDEFINED):
    # Number.prototype.toFixed (ECMA-262 21.1.3.3): the exact value, rounded half up on the
    # magnitude, the sign put back after.
    import decimal
    f = _position(digits, 0)
    if f < 0 or f > 100:
        raise JsError("toFixed() digits argument must be between 0 and 100", "RangeError")
    v = _num(x)
    if v != v:
        return "NaN"
    if abs(v) >= 1e21 or math.isinf(v):
        return _str(v)
    with decimal.localcontext() as ctx:
        ctx.prec = 200
        d = decimal.Decimal(abs(v)).quantize(decimal.Decimal(1).scaleb(-int(f)), rounding=decimal.ROUND_HALF_UP)
        t = format(d, "f")
    return ("-" if v < 0 else "") + t


def _sort(xs, cmp=UNDEFINED):
    # Array.prototype.sort: stable; undefined last and never passed to the comparator; without
    # one, by the elements' strings in code-unit order.
    present = [e for e in xs if e is not UNDEFINED]
    holes = len(xs) - len(present)
    if cmp is UNDEFINED:
        key = functools.cmp_to_key(lambda a, b: -1 if _u16(_str(a)) < _u16(_str(b)) else (1 if _u16(_str(a)) > _u16(_str(b)) else 0))
    else:
        def order(a, b):
            r = _num(cmp(a, b))
            return 0 if r != r else (-1 if r < 0 else (1 if r > 0 else 0))
        key = functools.cmp_to_key(order)
    xs[:] = sorted(present, key=key) + [UNDEFINED] * holes
    return xs


class _Match(list):
    # RegExp.prototype.exec's result: the match and its captures, with index and input.
    pass


def _match_str(s, r=UNDEFINED):
    # String.prototype.match: with the g flag every match, else exec's result.
    if not isinstance(r, JsRegExp):
        raise JsError("match with a pattern that is not a regular expression literal has no Python form here", "TypeError")
    text = _str(s)
    if not r.is_global:
        m = r.compiled.search(_u16(text))
        if m is None:
            return None
        out = _Match([_w16(m.group(0))] + [UNDEFINED if g is None else _w16(g) for g in m.groups()])
        out.index = m.start()
        out.input = text
        return out
    found = [_w16(m.group(0)) for m in r.compiled.finditer(_u16(text))]
    return found if found else None


def _exec(r, s=UNDEFINED):
    if r.is_global:
        raise JsError("exec on a global regular expression (lastIndex) has no Python form here", "TypeError")
    text = _str(s)
    m = r.compiled.search(_u16(text))
    if m is None:
        return None
    out = _Match([_w16(m.group(0))] + [UNDEFINED if g is None else _w16(g) for g in m.groups()])
    out.index = m.start()
    out.input = text
    return out


def _object_entries(x=UNDEFINED):
    if x is None or x is UNDEFINED:
        raise JsError("Cannot convert undefined or null to object", "TypeError")
    return [[k, _idx(x, k) if not isinstance(x, dict) else x[k]] for k in _keys(x)]


def _array_from(x=UNDEFINED, f=UNDEFINED):
    if x is None or x is UNDEFINED:
        raise JsError(_str(x) + " is not iterable", "TypeError")
    if _is_iterable(x):
        items = _values(x)
    else:
        items = [_idx(x, i) for i in range(_to_length(_get(x, "length")))]
    return items if f is UNDEFINED else [f(e, i) for i, e in enumerate(items)]


def _to_string_m(x, radix=UNDEFINED):
    if radix is UNDEFINED or not _isnum(x) or _num(radix) == 10:
        return _str(x)
    r = int(_num(radix))
    if r < 2 or r > 36:
        raise JsError("toString() radix must be between 2 and 36", "RangeError")
    if math.isnan(x) or math.isinf(x):
        return _str(x)
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    neg = x < 0
    a = abs(x)
    ip = int(a)
    frac = a - ip
    out = ""
    while True:
        out = digits[ip % r] + out
        ip //= r
        if ip == 0:
            break
    if frac > 0:
        out += "."
        count = 0
        while frac > 0 and count < 52:
            frac *= r
            d = int(frac)
            out += digits[d]
            frac -= d
            count += 1
    return "-" + out if neg else out


def _math_abs(x):
    return abs(_num(x))


def _rounded(f, x):
    # Math.floor / ceil / trunc: NaN and the infinities are themselves, and a zero result keeps the
    # sign of a negative argument (-0), as in JavaScript.
    x = _num(x)
    if isinstance(x, float) and (x != x or math.isinf(x)):
        return x
    r = f(x)
    if r == 0 and (x < 0 or (x == 0 and math.copysign(1, x) < 0)):
        return -0.0
    return r


def _math_floor(x):
    return _rounded(math.floor, x)


def _math_ceil(x):
    return _rounded(math.ceil, x)


def _math_trunc(x):
    return _rounded(math.trunc, x)


def _math_sqrt(x):
    return math.sqrt(_num(x))


def _math_pow(a, b):
    return _pow(a, b)


def _object_keys(x):
    return _keys(x)


def _is_array(x):
    return isinstance(x, list)


_JSON_ESCAPES = {'"': '\\\\"', "\\\\": "\\\\\\\\", "\\b": "\\\\b", "\\f": "\\\\f", "\\n": "\\\\n", "\\r": "\\\\r", "\\t": "\\\\t"}


def _json_quote(s):
    out = ['"']
    for ch in s:
        c = ord(ch)
        if ch in _JSON_ESCAPES:
            out.append(_JSON_ESCAPES[ch])
        elif c < 0x20 or 0xD800 <= c <= 0xDFFF:
            out.append("\\\\u%04x" % c)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _json_str(x):
    """JSON.stringify's SerializeJSONProperty: the text, or None where JavaScript gives undefined."""
    if x is UNDEFINED:
        return None
    if x is None:
        return "null"
    if isinstance(x, bool):
        return "true" if x else "false"
    if _isnum(x):
        if isinstance(x, float) and (math.isnan(x) or math.isinf(x)):
            return "null"
        return _numstr(x)
    if isinstance(x, str):
        return _json_quote(x)
    if isinstance(x, list):
        return "[" + ",".join("null" if (t := _json_str(e)) is None else t for e in x) + "]"
    if isinstance(x, dict):
        parts = []
        for k in _own_keys(x):
            t = _json_str(x[k])
            if t is not None:
                parts.append(_json_quote(k) + ":" + t)
        return "{" + ",".join(parts) + "}"
    if callable(x) and not isinstance(x, (JsError, JsRegExp)):
        return None
    return "{}"


def _number_is_nan(x=UNDEFINED):
    return isinstance(x, float) and math.isnan(x)


def _number_is_finite(x=UNDEFINED):
    return _isnum(x) and not (isinstance(x, float) and (math.isnan(x) or math.isinf(x)))


def _number_is_integer(x=UNDEFINED):
    return _number_is_finite(x) and x == math.floor(x)


def _json_stringify(x=UNDEFINED):
    t = _json_str(x)
    return UNDEFINED if t is None else t


def _string_of(*a):
    return "" if len(a) == 0 else _str(a[0])


def _number_of(*a):
    return 0 if len(a) == 0 else _num(a[0])


def _global_is_nan(x=UNDEFINED):
    return _isnan(x)


def _global_is_finite(x=UNDEFINED):
    return not _isnan(x) and not math.isinf(_num(x))


def _boolean_of(x=UNDEFINED):
    return _truthy(x)


_fn_parse_int = lambda s=UNDEFINED, radix=UNDEFINED, *_rest: _parse_int(s, radix)
_fn_parse_float = lambda s=UNDEFINED, *_rest: _parse_float(s)
_fn_string = lambda x="", *_rest: _str(x)
_fn_number = lambda x=0, *_rest: _num(x)
_fn_boolean = lambda x=UNDEFINED, *_rest: _truthy(x)
_fn_is_nan = lambda x=UNDEFINED, *_rest: _isnan(x)


def _arr(*items):
    return list(items)


class _OSpread:
    def __init__(self, value):
        self.value = value


def _ospread(x):
    return _OSpread(x)


def _key(k, v):
    return (k, v)


def _obj(*parts):
    out = {}
    for p in parts:
        if isinstance(p, _OSpread):
            out.update(p.value)
        else:
            out[p[0]] = p[1]
    return out


def _template(texts, *vals):
    out = ""
    for i, t in enumerate(texts):
        out += t
        if i < len(vals):
            out += _str(vals[i])
    return _w16(out)


def _re_js(js, pattern, flags, is_global):
    return _re(pattern, flags, is_global)


def _add_assign(a, b):
    return _add(a, b)


def _sub_assign(a, b):
    return _sub(a, b)


def _mul_assign(a, b):
    return _mul(a, b)


def _div_assign(a, b):
    return _div(a, b)


def _rem_assign(a, b):
    return _rem(a, b)


def _pre_inc(a):
    return _dbl(_num(a) + 1)


def _post_inc(a):
    return _dbl(_num(a) + 1)


def _pre_dec(a):
    return _dbl(_num(a) - 1)


def _post_dec(a):
    return _dbl(_num(a) - 1)


def _put_member(o, k, v):
    return _put(o, k, v)
`;

/** A table's own entry for a key: never one of Object.prototype's (`hasOwnProperty`, `constructor`). */
function entry<T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return table !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;
}

/** String and array methods, as Python: `(receiver, args) => expression`. */
/**
 * Each graph operation is a prelude function of its own (#1278), so the lowering can be raised back:
 * a method is called with its receiver first and the arguments as written (so their number is kept).
 */
const METHODS: Record<string, string> = {
  trim: "_trim",
  trimStart: "_trim_start",
  trimEnd: "_trim_end",
  toUpperCase: "_to_upper",
  toLowerCase: "_to_lower",
  startsWith: "_starts_with",
  endsWith: "_ends_with",
  includes: "_includes",
  indexOf: "_index_of",
  lastIndexOf: "_last_index_of",
  slice: "_slice",
  substring: "_substring",
  split: "_split",
  join: "_join",
  repeat: "_repeat",
  charAt: "_char_at",
  charCodeAt: "_char_code_at",
  padStart: "_pad_start",
  padEnd: "_pad_end",
  toFixed: "_to_fixed",
  sort: "_sort",
  exec: "_exec",
  concat: "_concat",
  toString: "_to_string_m",
  test: "_test",
  map: "_map",
  filter: "_filter",
  forEach: "_for_each",
  some: "_some",
  every: "_every",
  find: "_find",
  findIndex: "_find_index",
  reduce: "_reduce",
  replace: "_replace",
  // Function.prototype.call, and the methods Set and Map share names with other values' own.
  call: "_fn_call",
  match: "_match_str",
  has: "_m_has",
  get: "_m_get",
  set: "_m_set",
  add: "_m_add",
  delete: "_m_delete",
  keys: "_m_keys",
  // DataView's methods.
  ...Object.fromEntries(
    ["Int8", "Uint8", "Int16", "Uint16", "Int32", "Uint32", "Float32", "Float64"].flatMap((k) => [
      [`get${k}`, `_view_get("${k}")`],
      [`set${k}`, `_view_set("${k}")`],
    ]),
  ),
  values: "_m_values",
  entries: "_m_entries",
  push: "_push",
  pop: "_pop",
};

/** Members of platform namespaces, as Python. */
const AMBIENT_MEMBERS: Record<string, Record<string, string>> = {
  Math: {
    abs: "_math_abs",
    floor: "_math_floor",
    ceil: "_math_ceil",
    trunc: "_math_trunc",
    round: "_round",
    sqrt: "_math_sqrt",
    max: "_max",
    min: "_min",
    pow: "_math_pow",
  },
  Object: { keys: "_object_keys", entries: "_object_entries" },
  Array: { isArray: "_is_array", from: "_array_from" },
  JSON: { stringify: "_json_stringify" },
  // Number.parseInt and Number.parseFloat are the global functions (ECMA-262 21.1.2.12–13).
  Number: {
    parseInt: "_parse_int",
    parseFloat: "_parse_float",
    // Number.isNaN / isFinite / isInteger do not convert their argument, unlike the globals.
    isNaN: "_number_is_nan",
    isFinite: "_number_is_finite",
    isInteger: "_number_is_integer",
  },
};

const AMBIENT_CALLS: Record<string, string> = {
  __yakccTry: "_try",
  String: "_string_of",
  Number: "_number_of",
  parseInt: "_parse_int",
  parseFloat: "_parse_float",
  isNaN: "_global_is_nan",
  isFinite: "_global_is_finite",
  Boolean: "_boolean_of",
};

/** Platform functions used as values (passed, stored), as the prelude functions that are them. */
const PLATFORM_VALUES: Record<string, string> = {
  Infinity: "_JS_INF",
  NaN: "_JS_NAN",
  parseInt: "_fn_parse_int",
  parseFloat: "_fn_parse_float",
  String: "_fn_string",
  Number: "_fn_number",
  Boolean: "_fn_boolean",
  isNaN: "_fn_is_nan",
};

const ERRORS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError"]);

/** Platform constructors called with `new`, as Python. Called without it, each is a TypeError. */
const CONSTRUCTORS: Record<string, string> = {
  Set: "_new_set",
  Map: "_new_map",
  ArrayBuffer: "_new_array_buffer",
  DataView: "_new_data_view",
  Uint8Array: "_new_uint8_array",
};

const isMemberRead = (label: string): boolean =>
  (label.startsWith(".") || label.startsWith("?.")) && !label.endsWith("=") && label !== "...";

/** JavaScript's whitespace (`\s`), as the contents of a character class. */
const JS_SPACE =
  "\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
const JS_NOT_LINE = "[^\\n\\r\\u2028\\u2029]";

/**
 * A regular expression literal as Python `re`, where the two mean the same: `.` stops at every
 * JavaScript line terminator, `$` without the m flag is the end, `\d` and `\w` are ASCII (the A
 * flag) and `\s` is JavaScript's whitespace. Refuses the sticky, unicode, multiline and dotAll
 * flags, unicode escapes and properties, and lookbehind.
 */
export function regexToPython(text: string): {
  readonly pattern: string;
  readonly flags: string;
  readonly global: boolean;
} {
  const close = text.lastIndexOf("/");
  const body = text.slice(1, close);
  const flags = text.slice(close + 1);
  for (const f of flags)
    if (!"gi".includes(f))
      throw new PyEmitError(`the regular expression flag ${f} has no Python form here`);
  let out = "";
  let inClass = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i] as string;
    if (c === "\\") {
      const n = body[i + 1] ?? "";
      i++;
      if (n === "s") out += inClass ? JS_SPACE : `[${JS_SPACE}]`;
      else if (n === "S") {
        if (inClass) throw new PyEmitError("\\S inside a character class has no Python form here");
        out += `[^${JS_SPACE}]`;
      } else if (n === "/") out += "/";
      else if (n === "u" && /^[0-9a-fA-F]{4}$/.test(body.slice(i + 1, i + 5))) {
        // A code unit, a surrogate included: the pattern and the text are both code units.
        out += `\\u${body.slice(i + 1, i + 5)}`;
        i += 4;
      } else if (n === "u" || n === "p" || n === "P" || n === "c" || n === "k")
        throw new PyEmitError(`the escape \\${n} has no Python form here`);
      else out += `\\${n}`;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      out += c;
      continue;
    }
    if (c === "[") {
      inClass = true;
      out += c;
      if (body[i + 1] === "^") {
        out += "^";
        i++;
      }
      continue;
    }
    if (c === ".") out += JS_NOT_LINE;
    else if (c === "$") out += "\\Z";
    else if (c === "(" && body.startsWith("(?<", i) && body[i + 3] !== "=" && body[i + 3] !== "!") {
      out += "(?P<";
      i += 2;
    } else if (c === "(" && (body.startsWith("(?<=", i) || body.startsWith("(?<!", i)))
      throw new PyEmitError("lookbehind has no Python form here");
    else out += c;
  }
  return {
    pattern: out,
    flags: `re.ASCII${flags.includes("i") ? " | re.IGNORECASE" : ""}`,
    global: flags.includes("g"),
  };
}

/** A literal label (JavaScript text) as Python. */
function literal(label: string): string {
  if (label.startsWith("/") && label.lastIndexOf("/") > 0) {
    const r = regexToPython(label);
    // The JavaScript literal is kept beside its Python form, for the raiser.
    return `_re_js(${JSON.stringify(label)}, ${JSON.stringify(r.pattern)}, ${r.flags}, ${r.global ? "True" : "False"})`;
  }
  if (label === "true") return "True";
  if (label === "false") return "False";
  if (label === "null") return "None";
  if (label === "undefined" || label === "Uninitialized") return "UNDEFINED";
  if (label.startsWith('"')) return JSON.stringify(JSON.parse(label) as string);
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(label)) return label;
  if (label === "NaN") return "_JS_NAN";
  if (label === "Infinity") return "_JS_INF";
  throw new PyEmitError(`the literal ${label} has no Python form`);
}

/** Lowers a graph to a Python module defining `f`. Throws PyEmitError for what it does not lower. */
export function emitPython(input: DucGraph): string {
  // ECMAScript's operations: each generic operation as the case of them it is (#1310).
  const g = ecmaScriptView(input);
  try {
    printLineForm(g);
  } catch (e) {
    throw new PyEmitError(e instanceof Error ? e.message : String(e));
  }
  if (g.mode !== undefined) throw new PyEmitError(`an ${g.mode} function has no form here`);
  if (g.mode !== undefined) throw new PyEmitError(`an ${g.mode} function has no form here`);
  const { params, body } = pyFunction(g, "", []);
  return [`def f(${params.join(", ")}):`, ...indent(body.length > 0 ? body : ["pass"]), ""].join(
    "\n",
  );
}

const indent = (lines: readonly string[]): string[] => lines.map((l) => `    ${l}`);

function pyFunction(
  source: DucGraph,
  prefix: string,
  bound: readonly string[],
): { params: string[]; body: string[] } {
  // The heap token orders the statements and is not written (#1285).
  const { graph: g, after } = loweringView(source);
  if (g.obs.length > 1) throw new PyEmitError("more than one observation");
  const branches = g.branches ?? [];
  const producer = new Map<ValueId, DucNode>();
  const consumers = new Map<ValueId, DucNode[]>();
  for (const node of g.nodes) {
    for (const v of node.outputs) producer.set(v, node);
    for (const v of node.inputs) consumers.set(v, [...(consumers.get(v) ?? []), node]);
  }
  const owners = joinOwners(g);
  const loops = g.nodes.filter((n) => n.kind === "loop");
  // A function that reads `arguments` takes what it is called with as one list.
  const usesArguments =
    bound.length === 0 &&
    g.nodes.some(
      (n) => n.diamond?.reason === "platform-primitive" && n.diamond.symbol === "arguments",
    );
  const invariantOuter = new Map<ValueId, ValueId>();
  for (const loop of loops) {
    const rec = loop.loop as DucLoop;
    const offset = rec.carry.length + (rec.iterate !== undefined ? 1 : 0);
    rec.invariant.forEach((v, j) => invariantOuter.set(v, loop.inputs[offset + j] as ValueId));
  }

  const nameOf = (v: ValueId): string => {
    const outer = invariantOuter.get(v);
    if (outer !== undefined) return nameOf(outer);
    const p = producer.get(v);
    if (p?.kind === "param-source" && paramIndex(p.label) < bound.length)
      return bound[paramIndex(p.label)] as string;
    if (p?.kind === "diamond-source" && p.diamond !== undefined) {
      // `arguments` is the list of what the function was called with.
      if (
        p.diamond.reason === "platform-primitive" &&
        p.diamond.symbol === "arguments" &&
        usesArguments
      )
        return "_arguments";
      if (p.diamond.reason === "platform-primitive") return `@${p.diamond.symbol}`;
      return p.diamond.symbol;
    }
    return `${prefix}${v}`;
  };

  // Inline: literals, spreads, a method's callee (by name or by a computed key) and a platform
  // namespace's member, the condition of a while loop.
  const inline = new Set<NodeId>();
  const lazyBranches = new Set<string>();
  for (const node of g.nodes) {
    if (node.kind === "literal-source" && node.label !== "Uninitialized") inline.add(node.id);
    if (node.kind !== "op") continue;
    const label = node.label ?? "";
    if (label === "...") inline.add(node.id);
    // `(0, f)` as a callee is f: the call writes f, and the comma is not a value of its own.
    if (label === "," && producer.get(node.inputs[0] as ValueId)?.kind === "literal-source") {
      const users = consumers.get(node.outputs[0] as ValueId) ?? [];
      if (
        users.length === 1 &&
        users[0]?.label === "CallExpression" &&
        users[0].inputs[0] === node.outputs[0]
      )
        inline.add(node.id);
    }
    if (isMemberRead(label) || label === "ElementAccess") {
      const users = consumers.get(node.outputs[0] as ValueId) ?? [];
      const only = users[0];
      if (
        users.length === 1 &&
        only !== undefined &&
        (only.label === "CallExpression" ||
          (only.label === "NewExpression" && label !== "ElementAccess")) &&
        only.inputs[0] === node.outputs[0] &&
        only.inputs.indexOf(node.outputs[0] as ValueId, 1) === -1
      ) {
        inline.add(node.id);
      }
    }
  }
  for (const loop of loops) {
    const rec = loop.loop as DucLoop;
    if (rec.cond === undefined) continue;
    const body = bodyPathOf(loop);
    const mark = (v: ValueId, region: string): void => {
      const p = producer.get(v);
      if (
        p === undefined ||
        p.kind === "carry-source" ||
        p.kind === "diamond-source" ||
        p.kind === "literal-source"
      )
        return;
      if (p.region !== region)
        throw new PyEmitError(
          `the condition of loop ${loop.id} is not computed at the top of its body`,
        );
      if (new Set(consumers.get(v) ?? []).size > (v === rec.cond ? 0 : 1))
        throw new PyEmitError(`the condition of loop ${loop.id} shares a value with the body`);
      inline.add(p.id);
      const owner = owners.get(p.id);
      if (p.kind === "sel" && owner !== undefined && owner.cond === p.inputs[0]) {
        lazyBranches.add(owner.id);
        mark(p.inputs[0] as ValueId, region);
        if (p.inputs[1] !== p.inputs[0]) mark(p.inputs[1] as ValueId, sidePath(owner, "t"));
        if (p.inputs[2] !== p.inputs[0]) mark(p.inputs[2] as ValueId, sidePath(owner, "e"));
        return;
      }
      for (const input of p.inputs) mark(input, region);
    };
    mark(rec.cond, body);
  }

  const ref = (v: ValueId): string => {
    const p = producer.get(v);
    if (p === undefined || !inline.has(p.id)) {
      const name = nameOf(v);
      if (name.startsWith("@")) {
        // A platform function passed as a value is its prelude helper.
        const asValue = entry(PLATFORM_VALUES, name.slice(1));
        if (asValue === undefined) {
          throw new PyEmitError(
            `the platform name ${name.slice(1)} is used as a value; Python has no form for it`,
          );
        }
        return asValue;
      }
      return name;
    }
    // A spread is written as it is: `*xs` is an argument, not an expression to parenthesize.
    if (p.label === "...") return render(p);
    return `(${render(p)})`;
  };

  /** The value an invariant stands for, through each loop it reaches into. */
  const outerOf = (v: ValueId): ValueId => {
    const outer = invariantOuter.get(v);
    return outer === undefined ? v : outerOf(outer);
  };

  /** The platform namespace and member a callee reads, when it is one. */
  const ambientMember = (callee: ValueId): { ns: string; member: string } | undefined => {
    const p = producer.get(callee);
    if (p === undefined || !inline.has(p.id) || !isMemberRead(p.label ?? "")) return undefined;
    const base = producer.get(outerOf(p.inputs[0] as ValueId));
    if (base?.kind !== "diamond-source" || base.diamond?.reason !== "platform-primitive")
      return undefined;
    return { ns: base.diamond.symbol, member: (p.label ?? "").replace(/^\??\./, "") };
  };

  const render = (node: DucNode): string => {
    if (node.kind === "literal-source") return literal(node.label ?? "");
    if (node.kind === "sel") {
      const [c, a, b] = node.inputs as [ValueId, ValueId, ValueId];
      if (lazyBranches.has(owners.get(node.id)?.id ?? "")) {
        if (b === c) return `_lazy_and(${ref(c)}, lambda: ${ref(a)})`;
        if (a === c) return `_lazy_or(${ref(c)}, lambda: ${ref(b)})`;
        return `_lazy_sel(${ref(c)}, lambda: ${ref(a)}, lambda: ${ref(b)})`;
      }
      return `_sel(${ref(c)}, ${ref(a)}, ${ref(b)})`;
    }
    if (node.kind !== "op") throw new PyEmitError(`a ${node.kind} is not an expression`);
    const label = node.label ?? "";
    const ins = node.inputs;
    const arg = (i: number): string => ref(ins[i] as ValueId);
    if (ins.length === 2) {
      const binary: Record<string, string> = {
        "+": "_add",
        "-": "_sub",
        "*": "_mul",
        "/": "_div",
        "%": "_rem",
        "**": "_pow",
        "<<": "_shl",
        ">>": "_shr",
        ">>>": "_ushr",
        "&": "_band",
        "|": "_bor",
        "^": "_bxor",
        "<": "_lt",
        ">": "_gt",
        "<=": "_le",
        ">=": "_ge",
        "===": "_seq",
        "!==": "_sne",
        "&&": "_and",
        "||": "_or",
        "??": "_nullish",
        in: "_has_key",
        ElementAccess: "_idx",
        "ElementAccess?.": "_idx_opt",
        ",": "_comma",
      };
      const fn = entry(binary, label);
      if (fn !== undefined) return `${fn}(${arg(0)}, ${arg(1)})`;
      if (label === "==" && producer.get(ins[1] as ValueId)?.label === "null")
        return `_is_nullish(${arg(0)})`;
    }
    if (ins.length === 1) {
      const unary: Record<string, string> = {
        "!": "_not",
        "-": "_neg",
        "+": "_pos",
        "~": "_bnot",
        TypeOfExpression: "_typeof",
        VoidExpression: "_void_of",
      };
      const fn = entry(unary, label);
      if (fn !== undefined) return `${fn}(${arg(0)})`;
      if (label === "...") return `*_values(${arg(0)})`;
      if (isMemberRead(label)) {
        const name = label.replace(/^\??\./, "");
        const base = producer.get(outerOf(ins[0] as ValueId));
        if (
          base?.kind === "diamond-source" &&
          base.diamond?.reason === "platform-primitive" &&
          base.diamond.symbol === "Symbol"
        ) {
          if (name === "iterator") return "_SYM_ITERATOR";
          throw new PyEmitError(`${base.diamond.symbol}.${name} has no Python form here`);
        }
        return `${label.startsWith("?.") ? "_get_opt" : "_get"}(${arg(0)}, ${JSON.stringify(name)})`;
      }
    }
    if (label === "CallExpression" || label === "CallExpression?." || label === "NewExpression") {
      // `(0, f)(x)` calls f with no receiver: the comma's first operand is a literal.
      let callee = ins[0] as ValueId;
      const viaComma = producer.get(callee);
      let detached = false;
      if (
        viaComma?.label === "," &&
        producer.get(viaComma.inputs[0] as ValueId)?.kind === "literal-source" &&
        inline.has(viaComma.id)
      ) {
        callee = viaComma.inputs[1] as ValueId;
        detached = true;
      }
      const args = ins.slice(1).map((v) => ref(v));
      const amb = ambientMember(callee);
      if (amb !== undefined) {
        const fn = entry(entry(AMBIENT_MEMBERS, amb.ns), amb.member);
        if (fn === undefined)
          throw new PyEmitError(`${amb.ns}.${amb.member} has no Python form here`);
        if (amb.ns === "JSON" && args.length > 1)
          throw new PyEmitError(
            "JSON.stringify with a replacer or an indent has no Python form here",
          );
        return `${fn}(${args.join(", ")})`;
      }
      const cp = producer.get(callee);
      const platform = producer.get(outerOf(callee));
      const sym =
        platform?.kind === "diamond-source" && platform.diamond?.reason === "platform-primitive"
          ? platform.diamond.symbol
          : cp?.kind === "diamond-source" && cp.diamond?.reason === "platform-primitive"
            ? cp.diamond.symbol
            : undefined;
      if (sym !== undefined) {
        // A regex literal, as the lifter writes it (#2367): lowered as the literal it was.
        if (sym === "RegExp" && label === "NewExpression") {
          const text = regexLiteralOf(ins, producer);
          if (text !== undefined) return literal(text);
        }
        if (ERRORS.has(sym))
          return `${label === "NewExpression" ? "_new_error" : "_call_error"}(${[JSON.stringify(sym), ...args].join(", ")})`;
        const make = entry(CONSTRUCTORS, sym);
        if (make !== undefined) {
          if (label !== "NewExpression")
            throw new PyEmitError(
              `${sym}(...) without new is a TypeError; it has no Python form here`,
            );
          return `${make}(${args.join(", ")})`;
        }
        const call = entry(AMBIENT_CALLS, sym);
        if (call === undefined) throw new PyEmitError(`${sym}(...) has no Python form here`);
        return `${call}(${args.join(", ")})`;
      }
      if (cp !== undefined && inline.has(cp.id) && isMemberRead(cp.label ?? "")) {
        if ((cp.label ?? "").startsWith("?."))
          throw new PyEmitError("an optional method call has no Python form here");
        const method = (cp.label ?? "").replace(/^\??\./, "");
        const fn = entry(METHODS, method);
        if (fn === undefined) throw new PyEmitError(`the method ${method} has no Python form here`);
        return `${fn}(${[ref(cp.inputs[0] as ValueId), ...args].join(", ")})`;
      }
      if (label === "NewExpression")
        throw new PyEmitError("new of a value other than an Error has no Python form here");
      if (cp !== undefined && inline.has(cp.id) && cp.label === "ElementAccess" && !detached)
        // A method call by a computed key: the function read from the receiver, called with it.
        // The function is read before the arguments are evaluated, as JavaScript reads it.
        return `_call_this(*_method(${ref(cp.inputs[0] as ValueId)}, ${ref(cp.inputs[1] as ValueId)})${args.map((a) => `, ${a}`).join("")})`;
      const call =
        label === "CallExpression?." ? "_call_opt" : detached ? "_call_detached" : "_call";
      return `${call}(${[ref(callee), ...args].join(", ")})`;
    }
    if (label === "ArrayLiteral") {
      // A spread is written in the call itself: `*xs` is not an expression on its own.
      const items = ins.map((v) => {
        const p = producer.get(v);
        return p !== undefined && p.label === "..."
          ? `*_values(${ref(p.inputs[0] as ValueId)})`
          : ref(v);
      });
      return `_arr(${items.join(", ")})`;
    }
    if (label.startsWith("object:")) {
      const entries = JSON.parse(label.slice("object:".length)) as unknown[];
      let at = 0;
      const next = (): string => ref(ins[at++] as ValueId);
      const parts = entries.map((entry) => {
        if (entry === null) return `_ospread(${next()})`;
        if (typeof entry === "string") return `_key(${JSON.stringify(entry)}, ${next()})`;
        if (entry === 1) {
          // A computed key: the key's value, as a property key, then the entry's value.
          const key = next();
          return `_key(_str(${key}), ${next()})`;
        }
        throw new PyEmitError("an object with a method or an accessor has no Python form here");
      });
      return `_obj(${parts.join(", ")})`;
    }
    if (label.startsWith("template:")) {
      const texts = JSON.parse(label.slice("template:".length)) as string[];
      return `_template([${texts.map((t) => JSON.stringify(t)).join(", ")}]${ins.map((v) => `, ${ref(v)}`).join("")})`;
    }
    // An operation reference (#1362), as the member call it is written as.
    const opRef = /^Math\.(\w+)$/.exec(label)?.[1];
    const opFn = opRef !== undefined ? AMBIENT_MEMBERS.Math?.[opRef] : undefined;
    if (opFn !== undefined) return `${opFn}(${ins.map((v) => ref(v)).join(", ")})`;
    throw new PyEmitError(`the operation "${label}" has no Python form`);
  };

  const statementsOf = (node: DucNode): string[] => {
    const out = node.outputs[0];
    const label = node.label ?? "";
    if (node.kind === "literal-source") return [`${nameOf(out as ValueId)} = _uninit()`];
    if (node.kind === "sel") return [`${nameOf(out as ValueId)} = ${render(node)}`];
    if (node.kind !== "op") throw new PyEmitError(`a ${node.kind} is not a statement`);
    const arg = (i: number): string => ref(node.inputs[i] as ValueId);
    if (label === "throw") return [`_throw(${arg(0)})`];
    if (out === undefined) {
      // A call or another expression run for its effect.
      return [render(node)];
    }
    const name = nameOf(out);
    if (node.closure !== undefined) {
      if (label !== "closure" && label !== "function")
        throw new PyEmitError(
          `a closure that is ${label.replace(/ closure$/, "")} has no form here`,
        );
      if (label === "function" && readsOwnReceiver(node.closure))
        throw new PyEmitError("a function with its own receiver (this) has no Python form here");
      const inner = pyFunction(
        node.closure,
        `${prefix}${node.id}_`,
        node.inputs.map((v) => ref(v)),
      );
      if (node.namedByKey === 1)
        throw new PyEmitError(
          "a function its object entry's computed key names has no Python form here",
        );
      return [
        `def ${name}(${inner.params.join(", ")}):`,
        ...indent(inner.body.length > 0 ? inner.body : ["pass"]),
        // Its JavaScript name (#1825), which the def's is not: a note raising reads.
        ...(node.name !== undefined
          ? [JSON.stringify(`${NAME_MARKER}${JSON.stringify(node.name)}`)]
          : []),
      ];
    }
    // A compound assignment and a step are operations of their own, as the graph has them.
    const compound: Record<string, string> = {
      "+=": "_add_assign",
      "-=": "_sub_assign",
      "*=": "_mul_assign",
      "/=": "_div_assign",
      "%=": "_rem_assign",
      "++": "_pre_inc",
      "post++": "_post_inc",
      "--": "_pre_dec",
      "post--": "_post_dec",
    };
    const fn = entry(compound, label);
    if (fn !== undefined) return [`${name} = ${fn}(${node.inputs.map((v) => ref(v)).join(", ")})`];
    if (label.startsWith(".") && label.endsWith("="))
      return [`${name} = _put_member(${arg(0)}, ${JSON.stringify(label.slice(1, -1))}, ${arg(1)})`];
    if (label === "[]=") return [`${name} = _put(${arg(0)}, ${arg(1)}, ${arg(2)})`];
    return [`${name} = ${render(node)}`];
  };
  const safeRender = (node: DucNode): string => {
    try {
      return render(node);
    } catch {
      return "";
    }
  };

  const nodeIndex = new Map(g.nodes.map((n, i) => [n.id, i] as const));
  /** The values of the inline nodes a statement writes inside it. */
  const inlined = (node: DucNode): ValueId[] =>
    node.inputs.flatMap((v) => {
      const p = producer.get(v);
      return p !== undefined && inline.has(p.id) && p.kind === "op"
        ? [...p.outputs, ...inlined(p)]
        : [];
    });
  const needs = (node: DucNode): ValueId[] => [
    ...node.inputs.flatMap((v) => {
      const p = producer.get(v);
      return p !== undefined && inline.has(p.id) ? needs(p) : [v];
    }),
    // An order edge to an inline operation waits for the statement that writes it.
    ...(after.get(node.id) ?? []).flatMap((v) => {
      const p = producer.get(v);
      return p !== undefined && inline.has(p.id) ? [v, ...needs(p)] : [v];
    }),
  ];
  /** The values made inside a region (a branch side or a loop body), nested regions included. */
  const madeWithin = (path: string): ValueId[] =>
    g.nodes.filter((n) => isPrefix(path, n.region)).flatMap((n) => n.outputs);
  /** What the nodes inside a region need from outside it, their order included. */
  const neededBy = (paths: readonly string[]): ValueId[] => {
    const inside = new Set(paths.flatMap(madeWithin));
    return g.nodes
      .filter((n) => paths.some((path) => isPrefix(path, n.region)))
      .flatMap((n) => [...n.inputs, ...(after.get(n.id) ?? [])])
      .filter((v) => !inside.has(v));
  };

  const emitBranch = (b: DucBranch): string[] => {
    const thenPath = sidePath(b, "t");
    const elsePath = sidePath(b, "e");
    const joins = g.nodes.filter((n) => owners.get(n.id)?.id === b.id);
    const thenAssign: string[] = [];
    const elseAssign: string[] = [];
    for (const j of joins) {
      const [, t, e] = j.inputs as [ValueId, ValueId, ValueId];
      const name = nameOf(j.outputs[0] as ValueId);
      // Python has no block scope: each side assigns the join's name.
      thenAssign.push(`${name} = ${ref(t)}`);
      elseAssign.push(`${name} = ${ref(e)}`);
    }
    const thenLines = [...emitScope(thenPath), ...thenAssign];
    const elseLines = [...emitScope(elsePath), ...elseAssign];
    return [
      `if _truthy(${ref(b.cond)}):`,
      ...indent(thenLines.length > 0 ? thenLines : ["pass"]),
      ...(elseLines.length > 0 ? ["else:", ...indent(elseLines)] : []),
    ];
  };

  const emitLoop = (loop: DucNode): string[] => {
    const rec = loop.loop as DucLoop;
    // #1330: `for await` is not in this lowering; core's change forced this one line.
    if (rec.iterate?.of === "async values")
      throw new PyEmitError("for await is not in the subset yet");
    const count = rec.carry.length;
    const carried = rec.carry.map((v) => nameOf(v));
    const before = carried.map((name, i) => `${name} = ${ref(loop.inputs[i] as ValueId)}`);
    const header =
      rec.iterate !== undefined
        ? `for ${nameOf(rec.iterate.element)} in ${rec.iterate.of === "values" ? "_values" : "_keys"}(${ref(loop.inputs[count] as ValueId)}):`
        : `while _truthy(${ref(rec.cond as ValueId)}):`;
    const body = emitScope(bodyPathOf(loop));
    // The next values are assigned together, as JavaScript's carried variables change at once.
    const next =
      carried.length > 0
        ? [
            `${carried.join(", ")}${carried.length === 1 ? "," : ""} = ${rec.next.map((v) => ref(v)).join(", ")}${carried.length === 1 ? "," : ""}`,
          ]
        : [];
    const after = loop.outputs.map((v, i) => `${nameOf(v)} = ${carried[i]}`);
    // An iterating loop's condition stops it before an element's body (#1276).
    const guard =
      rec.iterate !== undefined && rec.cond !== undefined
        ? [`if not _truthy(${ref(rec.cond)}):`, "    break"]
        : [];
    const inner = [...guard, ...body, ...next];
    return [...before, header, ...indent(inner.length > 0 ? inner : ["pass"]), ...after];
  };

  function emitScope(scope: string | undefined): string[] {
    interface Item {
      readonly first: number;
      readonly last: number;
      readonly produces: readonly ValueId[];
      readonly requires: readonly ValueId[];
      readonly lines: () => string[];
    }
    const items: Item[] = [];
    for (const node of g.nodes) {
      if (node.region !== scope || owners.has(node.id) || inline.has(node.id)) continue;
      if (
        node.kind === "param-source" ||
        node.kind === "diamond-source" ||
        node.kind === "carry-source" ||
        node.kind === "loop"
      )
        continue;
      items.push({
        first: nodeIndex.get(node.id) as number,
        last: node.label === "throw" ? 2 : 0,
        // A heap operation written inline (a spread) is done by the statement that writes it.
        produces: [...node.outputs, ...inlined(node)],
        requires: needs(node),
        lines: () => statementsOf(node),
      });
    }
    for (const loop of loops) {
      if (loop.region !== scope) continue;
      const body = bodyPathOf(loop);
      items.push({
        first: nodeIndex.get(loop.id) as number,
        last: 0,
        // A statement ordered after one inside the body comes after the loop.
        produces: [...loop.outputs, ...madeWithin(body)],
        requires: [
          ...new Set([...loop.inputs, ...(after.get(loop.id) ?? []), ...neededBy([body])]),
        ],
        lines: () => emitLoop(loop),
      });
    }
    for (const b of branches) {
      if (b.within !== scope || lazyBranches.has(b.id)) continue;
      const subtree = g.nodes.filter(
        (n) => isPrefix(sidePath(b, "t"), n.region) || isPrefix(sidePath(b, "e"), n.region),
      );
      const joins = g.nodes.filter((n) => owners.get(n.id)?.id === b.id);
      const innerValues = new Set(subtree.flatMap((n) => n.outputs));
      const requires = [
        b.cond,
        ...neededBy([sidePath(b, "t"), sidePath(b, "e")]),
        ...joins.flatMap((n) => n.inputs),
      ];
      items.push({
        first: Math.min(
          g.nodes.length,
          ...[...subtree, ...joins].map((n) => nodeIndex.get(n.id) as number),
        ),
        last: subtree.some((n) => n.label === "throw") ? 1 : 0,
        // A statement ordered after one inside a side comes after the branch.
        produces: [...joins.flatMap((n) => n.outputs), ...innerValues],
        requires: [...new Set(requires)].filter((v) => !innerValues.has(v)),
        lines: () => emitBranch(b),
      });
    }
    items.sort((a, b) => (a.last === b.last ? a.first - b.first : a.last - b.last));
    const producedBy = new Map<ValueId, number>();
    for (const [i, item] of items.entries()) for (const v of item.produces) producedBy.set(v, i);
    const done = new Set<number>();
    const lines: string[] = [];
    while (done.size < items.length) {
      const ready = (item: Item, i: number): boolean =>
        !done.has(i) &&
        item.requires.every((v) => {
          const p = producedBy.get(v);
          return p === undefined || p === i || done.has(p);
        });
      const rank = Math.min(...items.filter(ready).map((item) => item.last));
      const next = items.findIndex((item, i) => ready(item, i) && item.last === rank);
      if (next === -1) throw new PyEmitError("the graph has a cycle");
      done.add(next);
      lines.push(...(items[next] as Item).lines());
    }
    return lines;
  }

  const own = g.nodes
    .filter((n) => n.kind === "param-source" && paramIndex(n.label) >= bound.length)
    .sort((a, b) => paramIndex(a.label) - paramIndex(b.label));
  // A rest parameter is the arguments from its place on, as a list: `*name`, made a list.
  const rest = own.find((n) => isRestParam(n.label));
  const plain = own.filter((n) => n !== rest);
  const restName = rest !== undefined ? nameOf(rest.outputs[0] as ValueId) : undefined;
  const params = usesArguments
    ? ["*_args"]
    : // A JavaScript function ignores arguments past its parameters.
      [
        // A parameter declared a primitive is annotated so (#1370): the annotation keeps the mark.
        ...plain.map(
          (n) =>
            `${nameOf(n.outputs[0] as ValueId)}${isPrimitiveParam(n.label) ? ': "primitive"' : ""}=UNDEFINED`,
        ),
        restName !== undefined ? `*${restName}` : "*_rest",
      ];
  const bindings = usesArguments
    ? [
        "_arguments = list(_args)",
        ...plain.map(
          (n, i) =>
            `${nameOf(n.outputs[0] as ValueId)} = _args[${i}] if len(_args) > ${i} else UNDEFINED`,
        ),
        ...(restName !== undefined ? [`${restName} = list(_args[${plain.length}:])`] : []),
      ]
    : restName !== undefined
      ? [`${restName} = list(${restName})`]
      : [];
  // A free or ambient name that nothing uses is still part of the atom: it is read on its own.
  const used = new Set<ValueId>([...g.obs, ...branches.map((b) => b.cond)]);
  for (const node of g.nodes) for (const v of node.inputs) used.add(v);
  const unread = g.nodes
    .filter((n) => n.kind === "diamond-source" && !used.has(n.outputs[0] as ValueId))
    .map((n) => {
      const d = n.diamond as { reason: string; symbol: string };
      return d.reason === "platform-primitive"
        ? `_platform(${JSON.stringify(d.symbol)})`
        : `_unread(lambda: ${d.symbol})`;
    });
  const body = [...bindings, ...unread, ...emitScope(undefined)];
  const obs = g.obs[0];
  // No observation: the function computes nothing it returns (NONE, not an undefined returned).
  body.push(obs !== undefined ? `return ${ref(obs)}` : "return NONE");
  return { params, body };
}

/**
 * `new RegExp(pattern, flags)` of constant strings, as the lifter writes a regex literal (#2367): its
 * literal text, `/pattern/flags`, for the literal's lowering; undefined for any other construction.
 */
