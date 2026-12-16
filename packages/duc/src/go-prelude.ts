// SPDX-License-Identifier: Apache-2.0
/**
 * JavaScript's meaning in Go (#1278): the runtime every Go lowering of a graph starts with. Values
 * are dynamic (`any`): a number is float64 (JavaScript's numbers are doubles, so this is exact), a
 * string is string, a boolean is bool, null is nil, undefined is `Undefined`, an array is `*Array`
 * and an object is `*Object` (both references, as in JavaScript, so a write is seen by every holder;
 * an object keeps its keys in insertion order). A throw is a panic of `*JsThrow`.
 */
export const GO_PRELUDE = `package main

import (
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// A string is ECMAScript's (#1313): a sequence of UTF-16 code units. It is held as a Go string in
// WTF-8, so a well-formed one is ordinary UTF-8 and a lone surrogate is kept, encoded as UTF-8
// would encode its code point. length, indexes, slices and order are all in code units.
func units(s string) []uint16 {
	out := make([]uint16, 0, len(s))
	for i := 0; i < len(s); {
		c := s[i]
		if c < 0x80 {
			out = append(out, uint16(c))
			i++
			continue
		}
		if c == 0xED && i+2 < len(s) && s[i+1] >= 0xA0 && s[i+1] <= 0xBF {
			out = append(out, 0xD000|uint16(s[i+1]&0x3F)<<6|uint16(s[i+2]&0x3F))
			i += 3
			continue
		}
		r, w := utf8.DecodeRuneInString(s[i:])
		if r >= 0x10000 {
			r1, r2 := utf16.EncodeRune(r)
			out = append(out, uint16(r1), uint16(r2))
		} else {
			out = append(out, uint16(r))
		}
		i += w
	}
	return out
}

// fromUnits is units' inverse: a surrogate pair is one character again, a lone surrogate stays.
func fromUnits(u []uint16) string {
	var b strings.Builder
	for i := 0; i < len(u); i++ {
		c := rune(u[i])
		if c >= 0xD800 && c <= 0xDBFF && i+1 < len(u) && u[i+1] >= 0xDC00 && u[i+1] <= 0xDFFF {
			b.WriteRune(utf16.DecodeRune(c, rune(u[i+1])))
			i++
		} else if c >= 0xD800 && c <= 0xDFFF {
			b.WriteByte(0xED)
			b.WriteByte(byte(0x80 | (c>>6)&0x3F))
			b.WriteByte(byte(0x80 | c&0x3F))
		} else {
			b.WriteRune(c)
		}
	}
	return b.String()
}

// cat joins two strings; a lone high surrogate meeting a lone low one makes one character.
func cat(a, b string) string {
	n := len(a)
	if n >= 3 && len(b) >= 3 && a[n-3] == 0xED && a[n-2] >= 0xA0 && a[n-2] <= 0xAF && b[0] == 0xED && b[1] >= 0xB0 && b[1] <= 0xBF {
		return a[:n-3] + fromUnits(append(units(a[n-3:]), units(b[:3])...)) + b[3:]
	}
	return a + b
}

// unitIndex is the first code-unit index at or after from where needle starts in hay, or -1.
func unitIndex(hay, needle []uint16, from int) int {
	for i := from; i+len(needle) <= len(hay); i++ {
		j := 0
		for j < len(needle) && hay[i+j] == needle[j] {
			j++
		}
		if j == len(needle) {
			return i
		}
	}
	return -1
}

func unitLess(a, b []uint16) int {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	return len(a) - len(b)
}

type undefinedT struct{}

var Undefined any = undefinedT{}

type Array struct{ Items []any }

type Object struct {
	Keys []string
	Vals map[string]any
}

type JsThrow struct{ Value any }

type JsError struct {
	Kind    string
	Message string
}

func NewObject() *Object { return &Object{Vals: map[string]any{}} }

func (o *Object) Set(k string, v any) {
	if _, ok := o.Vals[k]; !ok {
		o.Keys = append(o.Keys, k)
	}
	o.Vals[k] = v
}

func throw(v any) any { panic(&JsThrow{v}) }

func newError(kind string, msg any) any {
	m := ""
	if msg != Undefined {
		m = str(msg)
	}
	return &JsError{Kind: kind, Message: m}
}

type objSpread struct{ o any }

// obj builds an object from key/value pairs; a spread part merges another object's fields.
func obj(parts ...any) any {
	o := NewObject()
	for i := 0; i < len(parts); i++ {
		if sp, ok := parts[i].(objSpread); ok {
			if src, ok := sp.o.(*Object); ok {
				for _, k := range src.Keys {
					o.Set(k, src.Vals[k])
				}
			}
			continue
		}
		o.Set(parts[i].(string), parts[i+1])
		i++
	}
	return o
}

func sel(c bool, a, b any) any {
	if c {
		return a
	}
	return b
}

func and(a, b any) any { return sel(truthy(a), b, a) }
func or(a, b any) any  { return sel(truthy(a), a, b) }
func nullish(a, b any) any {
	if a == nil || a == Undefined {
		return b
	}
	return a
}
func isNullish(a any) bool { return a == nil || a == Undefined }

func lazyAnd(a any, b func() any) any {
	if truthy(a) {
		return b()
	}
	return a
}
func lazyOr(a any, b func() any) any {
	if truthy(a) {
		return a
	}
	return b()
}
func lazySel(c any, a, b func() any) any {
	if truthy(c) {
		return a()
	}
	return b()
}

func isNum(x any) bool { _, ok := x.(float64); return ok }

func truthy(x any) bool {
	switch v := x.(type) {
	case nil:
		return false
	case undefinedT:
		return false
	case bool:
		return v
	case float64:
		return v != 0 && !math.IsNaN(v)
	case string:
		return v != ""
	}
	return true
}

func num(x any) float64 {
	switch v := x.(type) {
	case float64:
		return v
	case bool:
		if v {
			return 1
		}
		return 0
	case nil:
		return 0
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0
		}
		f, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return math.NaN()
		}
		return f
	}
	return math.NaN()
}

func numStr(f float64) string {
	if math.IsNaN(f) {
		return "NaN"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	if f == 0 {
		return "0"
	}
	// Number::toString: the shortest round-trip digits, laid out as ECMA-262 says.
	sign := ""
	if f < 0 {
		sign = "-"
		f = -f
	}
	e := strconv.FormatFloat(f, 'e', -1, 64)
	at := strings.IndexByte(e, 'e')
	digits := strings.Replace(e[:at], ".", "", 1)
	exp, _ := strconv.Atoi(e[at+1:])
	digits = strings.TrimRight(digits, "0")
	if digits == "" {
		digits = "0"
	}
	k, n := len(digits), exp+1
	switch {
	case k <= n && n <= 21:
		return sign + digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		return sign + digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		return sign + "0." + strings.Repeat("0", -n) + digits
	}
	es := strconv.Itoa(n - 1)
	if n-1 >= 0 {
		es = "+" + es
	}
	if k == 1 {
		return sign + digits + "e" + es
	}
	return sign + digits[:1] + "." + digits[1:] + "e" + es
}

// jsonLone writes the lone surrogate whose first byte was just read as \\uXXXX, past its other
// two bytes; a byte that is not one is U+FFFD, as Go decodes it.
func jsonLone(s string, i *int) string {
	j := *i - 1
	if s[j] == 0xED && j+2 < len(s) && s[j+1] >= 0xA0 && s[j+1] <= 0xBF {
		*i = j + 3
		return "\\\\u" + strconv.FormatInt(int64(units(s[j:j+3])[0]), 16)
	}
	return string(utf8.RuneError)
}

func jsonQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(s); {
		r, w := utf8.DecodeRuneInString(s[i:])
		i += w
		switch r {
		case '"':
			b.WriteString("\\\\\\"")
		case '\\\\':
			b.WriteString("\\\\\\\\")
		case '\\b':
			b.WriteString("\\\\b")
		case '\\f':
			b.WriteString("\\\\f")
		case '\\n':
			b.WriteString("\\\\n")
		case '\\r':
			b.WriteString("\\\\r")
		case '\\t':
			b.WriteString("\\\\t")
		default:
			if r < 0x20 {
				b.WriteString("\\\\u00")
				b.WriteString(strconv.FormatInt(int64(r)>>4, 16))
				b.WriteString(strconv.FormatInt(int64(r)&15, 16))
			} else if r == utf8.RuneError && w == 1 {
				// A lone surrogate (WTF-8) is escaped, as well-formed JSON.stringify does.
				b.WriteString(jsonLone(s, &i))
			} else {
				b.WriteRune(r)
			}
		}
	}
	b.WriteByte('"')
	return b.String()
}

// jsonStr is JSON.stringify's SerializeJSONProperty: the text, or false where JavaScript gives undefined.
func jsonStr(x any) (string, bool) {
	switch v := x.(type) {
	case undefinedT:
		return "", false
	case nil:
		return "null", true
	case bool:
		if v {
			return "true", true
		}
		return "false", true
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return "null", true
		}
		return numStr(v), true
	case string:
		return jsonQuote(v), true
	case *Array:
		parts := make([]string, len(v.Items))
		for i, e := range v.Items {
			t, ok := jsonStr(e)
			if !ok {
				t = "null"
			}
			parts[i] = t
		}
		return "[" + strings.Join(parts, ",") + "]", true
	case *Object:
		parts := []string{}
		for _, k := range v.Keys {
			if t, ok := jsonStr(v.Vals[k]); ok {
				parts = append(parts, jsonQuote(k)+":"+t)
			}
		}
		return "{" + strings.Join(parts, ",") + "}", true
	case func(...any) any:
		return "", false
	}
	return "{}", true
}

func jsonStringify(x any) any {
	if t, ok := jsonStr(x); ok {
		return t
	}
	return Undefined
}

func str(x any) string {
	switch v := x.(type) {
	case string:
		return v
	case nil:
		return "null"
	case undefinedT:
		return "undefined"
	case bool:
		if v {
			return "true"
		}
		return "false"
	case float64:
		return numStr(v)
	case *Array:
		parts := make([]string, len(v.Items))
		for i, e := range v.Items {
			if e == nil || e == Undefined {
				parts[i] = ""
			} else {
				parts[i] = str(e)
			}
		}
		return joinStrings(parts, ",")
	case *JsError:
		return v.Kind + ": " + v.Message
	}
	return "[object Object]"
}

func joinStrings(parts []string, sep string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out = cat(out, sep)
		}
		out = cat(out, p)
	}
	return out
}

func add(a, b any) any {
	_, as := a.(string)
	_, bs := b.(string)
	_, aa := a.(*Array)
	_, ba := b.(*Array)
	_, ao := a.(*Object)
	_, bo := b.(*Object)
	if as || bs || aa || ba || ao || bo {
		return cat(str(a), str(b))
	}
	return num(a) + num(b)
}

func sub(a, b any) any { return num(a) - num(b) }
func mul(a, b any) any { return num(a) * num(b) }
func div(a, b any) any { return num(a) / num(b) }
func rem(a, b any) any { return math.Mod(num(a), num(b)) }
func pow(a, b any) any { return math.Pow(num(a), num(b)) }
func neg(a any) any    { return -num(a) }

func lt(a, b any) bool {
	if as, ok := a.(string); ok {
		if bs, ok := b.(string); ok {
			return unitLess(units(as), units(bs)) < 0
		}
	}
	return num(a) < num(b)
}
func gt(a, b any) bool { return lt(b, a) }
func le(a, b any) bool {
	if as, ok := a.(string); ok {
		if bs, ok := b.(string); ok {
			return unitLess(units(as), units(bs)) <= 0
		}
	}
	x, y := num(a), num(b)
	return x <= y
}
func ge(a, b any) bool { return le(b, a) }

func seq(a, b any) bool {
	switch x := a.(type) {
	case float64:
		y, ok := b.(float64)
		return ok && x == y
	case string:
		y, ok := b.(string)
		return ok && x == y
	case bool:
		y, ok := b.(bool)
		return ok && x == y
	case nil:
		return b == nil
	case undefinedT:
		return b == Undefined
	}
	return a == b
}

func typeOf(x any) string {
	switch x.(type) {
	case undefinedT:
		return "undefined"
	case bool:
		return "boolean"
	case float64:
		return "number"
	case string:
		return "string"
	case func(...any) any:
		return "function"
	}
	return "object"
}

func get(o any, k string) any {
	switch v := o.(type) {
	case *Object:
		if x, ok := v.Vals[k]; ok {
			return x
		}
		return Undefined
	case *Array:
		if k == "length" {
			return float64(len(v.Items))
		}
	case string:
		if k == "length" {
			return float64(len(units(v)))
		}
	case *JsError:
		if k == "message" {
			return v.Message
		}
		if k == "name" {
			return v.Kind
		}
	case nil, undefinedT:
		return throw(&JsError{"TypeError", "Cannot read properties of " + str(o) + " (reading '" + k + "')"})
	}
	return Undefined
}

func idx(o any, i any) any {
	switch v := o.(type) {
	case *Array:
		f := num(i)
		if f == math.Trunc(f) && f >= 0 && int(f) < len(v.Items) {
			return v.Items[int(f)]
		}
		return Undefined
	case string:
		r := units(v)
		f := num(i)
		if f == math.Trunc(f) && f >= 0 && int(f) < len(r) {
			return fromUnits(r[int(f) : int(f)+1])
		}
		return Undefined
	case *Object:
		return get(v, str(i))
	case nil, undefinedT:
		return throw(&JsError{"TypeError", "Cannot read properties of " + str(o)})
	}
	return Undefined
}

func put(o any, k any, v any) any {
	switch x := o.(type) {
	case *Object:
		x.Set(str(k), v)
	case *Array:
		f := num(k)
		for int(f) >= len(x.Items) {
			x.Items = append(x.Items, Undefined)
		}
		x.Items[int(f)] = v
	}
	return o
}

func values(o any) []any {
	switch v := o.(type) {
	case *Array:
		return append([]any{}, v.Items...)
	case string:
		// Iterating a string gives its code points: a pair is one, a lone surrogate is one.
		out := []any{}
		u := units(v)
		for i := 0; i < len(u); i++ {
			if u[i] >= 0xD800 && u[i] <= 0xDBFF && i+1 < len(u) && u[i+1] >= 0xDC00 && u[i+1] <= 0xDFFF {
				out = append(out, fromUnits(u[i:i+2]))
				i++
			} else {
				out = append(out, fromUnits(u[i:i+1]))
			}
		}
		return out
	}
	return throw(&JsError{"TypeError", str(o) + " is not iterable"}).([]any)
}

func keys(o any) []any {
	switch v := o.(type) {
	case *Object:
		out := []any{}
		for _, k := range v.Keys {
			out = append(out, k)
		}
		return out
	case *Array:
		out := []any{}
		for i := range v.Items {
			out = append(out, strconv.Itoa(i))
		}
		return out
	}
	return []any{}
}

func arr(items ...any) any { return &Array{Items: items} }

func spread(parts ...[]any) any {
	out := []any{}
	for _, p := range parts {
		out = append(out, p...)
	}
	return &Array{Items: out}
}

func call(f any, args ...any) any {
	fn, ok := f.(func(...any) any)
	if !ok {
		return throw(&JsError{"TypeError", str(f) + " is not a function"})
	}
	return fn(args...)
}

func arg(args []any, i int) any {
	if i < len(args) {
		return args[i]
	}
	return Undefined
}

// primArg is arg for a parameter declared a primitive (#1370): the name keeps the mark.
func primArg(args []any, i int) any {
	return arg(args, i)
}

func restArgs(args []any, i int) any {
	if i >= len(args) {
		return &Array{Items: []any{}}
	}
	return &Array{Items: append([]any{}, args[i:]...)}
}

func round(x any) any { return math.Floor(num(x) + 0.5) }

func mathMax(xs ...any) any {
	m := math.Inf(-1)
	for _, x := range xs {
		f := num(x)
		if math.IsNaN(f) {
			return math.NaN()
		}
		m = math.Max(m, f)
	}
	return m
}

func mathMin(xs ...any) any {
	m := math.Inf(1)
	for _, x := range xs {
		f := num(x)
		if math.IsNaN(f) {
			return math.NaN()
		}
		m = math.Min(m, f)
	}
	return m
}

func strMethod(s any) string {
	v, ok := s.(string)
	if !ok {
		return str(s)
	}
	return v
}

func indexOf(s any, x any) any {
	if v, ok := s.(string); ok {
		return float64(unitIndex(units(v), units(str(x)), 0))
	}
	if a, ok := s.(*Array); ok {
		for i, e := range a.Items {
			if seq(e, x) {
				return float64(i)
			}
		}
	}
	return float64(-1)
}

func includes(s any, x any) any {
	if v, ok := s.(string); ok {
		return unitIndex(units(v), units(str(x)), 0) >= 0
	}
	if a, ok := s.(*Array); ok {
		for _, e := range a.Items {
			if seq(e, x) {
				return true
			}
		}
	}
	return false
}

func clampIndex(x any, n int, d int) int {
	if x == Undefined {
		return d
	}
	f := num(x)
	if math.IsNaN(f) {
		return 0
	}
	i := int(math.Trunc(f))
	if i < 0 {
		i += n
		if i < 0 {
			i = 0
		}
	}
	if i > n {
		i = n
	}
	return i
}

func slice(s any, a any, b any) any {
	if v, ok := s.(string); ok {
		r := units(v)
		i, j := clampIndex(a, len(r), 0), clampIndex(b, len(r), len(r))
		if i >= j {
			return ""
		}
		return fromUnits(r[i:j])
	}
	if v, ok := s.(*Array); ok {
		i, j := clampIndex(a, len(v.Items), 0), clampIndex(b, len(v.Items), len(v.Items))
		if i >= j {
			return &Array{}
		}
		return &Array{Items: append([]any{}, v.Items[i:j]...)}
	}
	return Undefined
}

func split(s any, sep any) any {
	v := strMethod(s)
	if sep == Undefined {
		return arr(v)
	}
	var parts []string
	u, d := units(v), units(str(sep))
	if len(d) == 0 {
		for i := range u {
			parts = append(parts, fromUnits(u[i:i+1]))
		}
	} else {
		from := 0
		for {
			i := unitIndex(u, d, from)
			if i < 0 {
				break
			}
			parts = append(parts, fromUnits(u[from:i]))
			from = i + len(d)
		}
		parts = append(parts, fromUnits(u[from:]))
	}
	out := make([]any, len(parts))
	for i, p := range parts {
		out[i] = p
	}
	return &Array{Items: out}
}

func join(xs any, sep any) any {
	s := ","
	if sep != Undefined {
		s = str(sep)
	}
	a, _ := xs.(*Array)
	parts := []string{}
	if a != nil {
		for _, e := range a.Items {
			if e == nil || e == Undefined {
				parts = append(parts, "")
			} else {
				parts = append(parts, str(e))
			}
		}
	}
	return joinStrings(parts, s)
}

func push(xs any, items ...any) any {
	a := xs.(*Array)
	a.Items = append(a.Items, items...)
	return float64(len(a.Items))
}

func mapArr(xs any, f any) any {
	a := xs.(*Array)
	items := append([]any{}, a.Items...)
	out := make([]any, len(items))
	for i, e := range items {
		out[i] = call(f, e, float64(i), xs)
	}
	return &Array{Items: out}
}

func filterArr(xs any, f any) any {
	a := xs.(*Array)
	out := []any{}
	for i, e := range append([]any{}, a.Items...) {
		if truthy(call(f, e, float64(i), xs)) {
			out = append(out, e)
		}
	}
	return &Array{Items: out}
}

func reduceArr(xs any, f any, init ...any) any {
	items := append([]any{}, xs.(*Array).Items...)
	start := 0
	var acc any
	if len(init) > 0 {
		acc = init[0]
	} else {
		if len(items) == 0 {
			return throw(&JsError{"TypeError", "Reduce of empty array with no initial value"})
		}
		acc, start = items[0], 1
	}
	for i := start; i < len(items); i++ {
		acc = call(f, acc, items[i], float64(i), xs)
	}
	return acc
}

func someArr(xs any, f any) any {
	for i, e := range append([]any{}, xs.(*Array).Items...) {
		if truthy(call(f, e, float64(i), xs)) {
			return true
		}
	}
	return false
}

func everyArr(xs any, f any) any {
	for i, e := range append([]any{}, xs.(*Array).Items...) {
		if !truthy(call(f, e, float64(i), xs)) {
			return false
		}
	}
	return true
}

func parseInt(s any, radix any) any {
	t := strings.TrimSpace(str(s))
	base := 10
	if radix != Undefined && num(radix) != 0 {
		base = int(num(radix))
	}
	sign := 1.0
	if strings.HasPrefix(t, "-") {
		sign, t = -1, t[1:]
	} else if strings.HasPrefix(t, "+") {
		t = t[1:]
	}
	if base == 16 && (strings.HasPrefix(t, "0x") || strings.HasPrefix(t, "0X")) {
		t = t[2:]
	}
	if base < 2 || base > 36 {
		return math.NaN()
	}
	end := 0
	for end < len(t) {
		c := t[end]
		var d int
		switch {
		case c >= '0' && c <= '9':
			d = int(c - '0')
		case c >= 'a' && c <= 'z':
			d = int(c-'a') + 10
		case c >= 'A' && c <= 'Z':
			d = int(c-'A') + 10
		default:
			d = 99
		}
		if d >= base {
			break
		}
		end++
	}
	if end == 0 {
		return math.NaN()
	}
	v, err := strconv.ParseInt(t[:end], base, 64)
	if err != nil {
		return math.NaN()
	}
	return sign * float64(v)
}

type RegExp struct {
	Re     *regexp.Regexp
	Global bool
}

var regexCache = map[string]*RegExp{}

func re(pattern string, global bool) any {
	key := pattern
	if global {
		key += "/g"
	}
	if r, ok := regexCache[key]; ok {
		return r
	}
	r := &RegExp{Re: regexp.MustCompile(pattern), Global: global}
	regexCache[key] = r
	return r
}

func reTest(r any, s any) any { return r.(*RegExp).Re.MatchString(str(s)) }

// expandReplacement applies JavaScript's replacement patterns ($$, $&, $\`, $', $n and $nn) to one match.
func expandReplacement(rep string, v string, loc []int) string {
	var b strings.Builder
	groups := len(loc)/2 - 1
	for i := 0; i < len(rep); i++ {
		c := rep[i]
		if c != '$' || i+1 >= len(rep) {
			b.WriteByte(c)
			continue
		}
		n := rep[i+1]
		switch {
		case n == '$':
			b.WriteByte('$')
			i++
		case n == '&':
			b.WriteString(v[loc[0]:loc[1]])
			i++
		case n == '\`':
			b.WriteString(v[:loc[0]])
			i++
		case n == '\\'':
			b.WriteString(v[loc[1]:])
			i++
		case n >= '0' && n <= '9':
			k := int(n - '0')
			used := 1
			if i+2 < len(rep) && rep[i+2] >= '0' && rep[i+2] <= '9' {
				if kk := k*10 + int(rep[i+2]-'0'); kk >= 1 && kk <= groups {
					k = kk
					used = 2
				}
			}
			if k < 1 || k > groups {
				b.WriteByte(c)
				continue
			}
			if loc[2*k] >= 0 {
				b.WriteString(v[loc[2*k]:loc[2*k+1]])
			}
			i += used
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

func replace(s any, pattern any, rep any) any {
	v := strMethod(s)
	t := str(rep)
	if r, ok := pattern.(*RegExp); ok {
		var locs [][]int
		if r.Global {
			locs = r.Re.FindAllStringSubmatchIndex(v, -1)
		} else if loc := r.Re.FindStringSubmatchIndex(v); loc != nil {
			locs = [][]int{loc}
		}
		var b strings.Builder
		last := 0
		for _, loc := range locs {
			b.WriteString(v[last:loc[0]])
			b.WriteString(expandReplacement(t, v, loc))
			last = loc[1]
		}
		b.WriteString(v[last:])
		return b.String()
	}
	p := str(pattern)
	i := strings.Index(v, p)
	if i < 0 {
		return v
	}
	return v[:i] + expandReplacement(t, v, []int{i, i + len(p)}) + v[i+len(p):]
}

func concat(s any, parts ...any) any {
	out := strMethod(s)
	for _, p := range parts {
		out = cat(out, str(p))
	}
	return out
}

func substring(s any, a any, b any) any {
	r := units(strMethod(s))
	n := len(r)
	clamp := func(x any, d int) int {
		if x == Undefined {
			return d
		}
		f := num(x)
		if math.IsNaN(f) || f < 0 {
			return 0
		}
		if int(f) > n {
			return n
		}
		return int(f)
	}
	i, j := clamp(a, 0), clamp(b, n)
	if i > j {
		i, j = j, i
	}
	return fromUnits(r[i:j])
}

func forEachArr(xs any, f any) any {
	for i, e := range append([]any{}, xs.(*Array).Items...) {
		call(f, e, float64(i), xs)
	}
	return Undefined
}

func findArr(xs any, f any) any {
	for i, e := range append([]any{}, xs.(*Array).Items...) {
		if truthy(call(f, e, float64(i), xs)) {
			return e
		}
	}
	return Undefined
}

func findIndexArr(xs any, f any) any {
	for i, e := range append([]any{}, xs.(*Array).Items...) {
		if truthy(call(f, e, float64(i), xs)) {
			return float64(i)
		}
	}
	return float64(-1)
}

// Platform functions as values, called back as JavaScript calls them (extra arguments ignored).
var fnParseInt any = func(a ...any) any { return parseInt(arg(a, 0), arg(a, 1)) }
var fnString any = func(a ...any) any {
	if len(a) == 0 {
		return ""
	}
	return str(a[0])
}
var fnNumber any = func(a ...any) any {
	if len(a) == 0 {
		return float64(0)
	}
	return num(a[0])
}
var fnBoolean any = func(a ...any) any { return truthy(arg(a, 0)) }

func hasKey(k any, o any) any {
	key := str(k)
	switch v := o.(type) {
	case *Object:
		_, ok := v.Vals[key]
		return ok
	case *Array:
		if key == "length" {
			return true
		}
		i, err := strconv.Atoi(key)
		return err == nil && i >= 0 && i < len(v.Items) && strconv.Itoa(i) == key
	}
	return throw(&JsError{"TypeError", "Cannot use 'in' operator to search for '" + key + "' in " + str(o)})
}

func isArray(x any) any {
	_, ok := x.(*Array)
	return ok
}

func charAt(s any, i any) any {
	r := units(strMethod(s))
	k := 0
	if i != Undefined {
		f := math.Trunc(num(i))
		if math.IsNaN(f) {
			f = 0
		}
		if f < 0 || f >= float64(len(r)) {
			return ""
		}
		k = int(f)
	}
	if k >= len(r) {
		return ""
	}
	return fromUnits(r[k : k+1])
}

func charCodeAt(s any, i any) any {
	c := charAt(s, i).(string)
	if c == "" {
		return math.NaN()
	}
	return float64(units(c)[0])
}

func at(s any, i any) any {
	if v, ok := s.(string); ok {
		r := units(v)
		k := int(math.Trunc(num(i)))
		if k < 0 {
			k += len(r)
		}
		if k < 0 || k >= len(r) {
			return Undefined
		}
		return fromUnits(r[k : k+1])
	}
	a := s.(*Array)
	k := int(math.Trunc(num(i)))
	if k < 0 {
		k += len(a.Items)
	}
	if k < 0 || k >= len(a.Items) {
		return Undefined
	}
	return a.Items[k]
}

func match(s any, r any) any {
	v := str(s)
	re, ok := r.(*RegExp)
	if !ok {
		re = &RegExp{Re: regexp.MustCompile(regexp.QuoteMeta(str(r)))}
	}
	if re.Global {
		all := re.Re.FindAllString(v, -1)
		if all == nil {
			return nil
		}
		out := &Array{}
		for _, m := range all {
			out.Items = append(out.Items, m)
		}
		return out
	}
	loc := re.Re.FindStringSubmatchIndex(v)
	if loc == nil {
		return nil
	}
	out := &Array{}
	for g := 0; g < len(loc)/2; g++ {
		if loc[2*g] < 0 {
			out.Items = append(out.Items, Undefined)
		} else {
			out.Items = append(out.Items, v[loc[2*g]:loc[2*g+1]])
		}
	}
	return out
}

func pop(a any) any {
	v := a.(*Array)
	if len(v.Items) == 0 {
		return Undefined
	}
	x := v.Items[len(v.Items)-1]
	v.Items = v.Items[:len(v.Items)-1]
	return x
}

func shift(a any) any {
	v := a.(*Array)
	if len(v.Items) == 0 {
		return Undefined
	}
	x := v.Items[0]
	v.Items = v.Items[1:]
	return x
}

func reverse(a any) any {
	v := a.(*Array)
	for i, j := 0, len(v.Items)-1; i < j; i, j = i+1, j-1 {
		v.Items[i], v.Items[j] = v.Items[j], v.Items[i]
	}
	return a
}

// toInt32 and toUint32 are JavaScript's ToInt32 and ToUint32.
func toUint32(x any) uint32 {
	f := num(x)
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	f = math.Mod(math.Trunc(f), 4294967296)
	if f < 0 {
		f += 4294967296
	}
	return uint32(f)
}

func toInt32(x any) int32 { return int32(toUint32(x)) }

func band(a any, b any) any { return float64(toInt32(a) & toInt32(b)) }
func bor(a any, b any) any  { return float64(toInt32(a) | toInt32(b)) }
func bxor(a any, b any) any { return float64(toInt32(a) ^ toInt32(b)) }
func shl(a any, b any) any  { return float64(toInt32(a) << (toUint32(b) & 31)) }
func shr(a any, b any) any  { return float64(toInt32(a) >> (toUint32(b) & 31)) }
func ushr(a any, b any) any { return float64(toUint32(a) >> (toUint32(b) & 31)) }
func bnot(a any) any        { return float64(^toInt32(a)) }

func isFiniteNumber(x any) any {
	f, ok := x.(float64)
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0)
}

func isIntegerNumber(x any) any {
	f, ok := x.(float64)
	return ok && !math.IsNaN(f) && !math.IsInf(f, 0) && f == math.Trunc(f)
}

// tryCatch is a try statement as the lifter writes it (#1276): the handler gets what the body threw
// (with no handler, the throw goes on); a finalizer runs however that ends, and its return wins.
func tryCatch(body any, handler any, rest ...any) (out any) {
	if len(rest) > 0 && rest[0] != Undefined {
		finalizer := rest[0]
		defer func() {
			r := recover()
			done := call(finalizer)
			if a, ok := done.(*Array); ok && len(a.Items) > 0 && seq(a.Items[0], float64(1)) {
				out = done
				return
			}
			if r != nil {
				panic(r)
			}
		}()
	}
	return catchOnly(body, handler)
}

func catchOnly(body any, handler any) (out any) {
	if handler == Undefined {
		return call(body)
	}
	defer func() {
		if r := recover(); r != nil {
			t, ok := r.(*JsThrow)
			if !ok {
				panic(r)
			}
			out = call(handler, t.Value)
		}
	}()
	return call(body)
}

var _ = sort.Strings

// Each graph operation has a function of its own, so the lowering can be raised back (#1278).

var NONE any = Undefined
var jsInfinity any = math.Inf(1)
var jsNaN any = math.NaN()

func uninit() any                 { return Undefined }
func platform(name string) any    { return Undefined }
func argumentsOf(args []any) any  { return &Array{Items: args} }
func not(a any) any               { return !truthy(a) }
func pos(a any) any               { return num(a) }
func sne(a, b any) any            { return !seq(a, b) }
func comma(a, b any) any          { return b }
func voidOf(a any) any            { return Undefined }
func addAssign(a, b any) any      { return add(a, b) }
func subAssign(a, b any) any      { return sub(a, b) }
func mulAssign(a, b any) any      { return mul(a, b) }
func divAssign(a, b any) any      { return div(a, b) }
func remAssign(a, b any) any      { return rem(a, b) }
func preInc(a any) any            { return num(a) + 1 }
func postInc(a any) any           { return num(a) + 1 }
func preDec(a any) any            { return num(a) - 1 }
func postDec(a any) any           { return num(a) - 1 }
func putMember(o any, k string, v any) any { return put(o, k, v) }
func freeze(x any) any            { return x }
func mathAbs(x any) any           { return math.Abs(num(x)) }
func mathFloor(x any) any         { return math.Floor(num(x)) }
func mathCeil(x any) any          { return math.Ceil(num(x)) }
func mathTrunc(x any) any         { return math.Trunc(num(x)) }
func mathSqrt(x any) any          { return math.Sqrt(num(x)) }
func mathPow(a, b any) any        { return pow(a, b) }
func objectKeys(x any) any        { return arr(keys(x)...) }
func isArrayV(x any) any          { return isArray(x) }
func isNaNNumber(x any) any       { f, ok := x.(float64); return ok && math.IsNaN(f) }
func globalIsNaN(x any) any       { return math.IsNaN(num(x)) }
func globalIsFinite(x any) any    { f := num(x); return !math.IsNaN(f) && !math.IsInf(f, 0) }
func booleanOf(x any) any         { return truthy(x) }
func trim(x any) any              { return strings.TrimSpace(strMethod(x)) }
func toUpper(x any) any           { return mapWellFormed(strMethod(x), strings.ToUpper) }
func toLower(x any) any           { return mapWellFormed(strMethod(x), strings.ToLower) }

// mapWellFormed applies f to the runs between lone surrogates, which Go's strings functions would
// turn into U+FFFD; a lone surrogate is kept as it is.
func mapWellFormed(s string, f func(string) string) string {
	var b strings.Builder
	from := 0
	for i := 0; i+2 < len(s); i++ {
		if s[i] == 0xED && s[i+1] >= 0xA0 && s[i+1] <= 0xBF {
			b.WriteString(f(s[from:i]))
			b.WriteString(s[i : i+3])
			i += 2
			from = i + 1
		}
	}
	b.WriteString(f(s[from:]))
	return b.String()
}
func startsWith(x, y any) any {
	a, b := units(strMethod(x)), units(str(y))
	return len(b) <= len(a) && unitLess(a[:len(b)], b) == 0
}
func endsWith(x, y any) any {
	a, b := units(strMethod(x)), units(str(y))
	return len(b) <= len(a) && unitLess(a[len(a)-len(b):], b) == 0
}

func stringOf(args ...any) any {
	if len(args) == 0 {
		return ""
	}
	return str(args[0])
}

func numberOf(args ...any) any {
	if len(args) == 0 {
		return float64(0)
	}
	return num(args[0])
}

func reJs(js string, pattern string, global bool) any { return re(pattern, global) }

func getOpt(o any, k string) any {
	if o == nil || o == Undefined {
		return Undefined
	}
	return get(o, k)
}

func idxOpt(o any, i any) any {
	if o == nil || o == Undefined {
		return Undefined
	}
	return idx(o, i)
}

func callOpt(f any, args ...any) any {
	if f == nil || f == Undefined {
		return Undefined
	}
	return call(f, args...)
}

func callDetached(f any, args ...any) any { return call(f, args...) }

func callError(kind string, msg any) any { return newError(kind, msg) }

func template(texts []string, vals ...any) any {
	var b strings.Builder
	for i, t := range texts {
		b.WriteString(t)
		if i < len(vals) {
			b.WriteString(str(vals[i]))
		}
	}
	return fromUnits(units(b.String()))
}

func toStringM(x any, rest ...any) any {
	if x == nil || x == Undefined {
		return throw(&JsError{"TypeError", "Cannot read properties of " + str(x) + " (reading 'toString')"})
	}
	f, isNum := x.(float64)
	if !isNum || len(rest) == 0 || rest[0] == Undefined {
		return str(x)
	}
	radix := int(num(rest[0]))
	if radix < 2 || radix > 36 {
		return throw(&JsError{"RangeError", "toString() radix must be between 2 and 36"})
	}
	if radix == 10 || math.IsNaN(f) || math.IsInf(f, 0) {
		return str(x)
	}
	digits := "0123456789abcdefghijklmnopqrstuvwxyz"
	neg := f < 0
	a := math.Abs(f)
	ip := math.Trunc(a)
	frac := a - ip
	var intDigits []byte
	if ip == 0 {
		intDigits = []byte{'0'}
	}
	for ip >= 1 {
		d := int(math.Mod(ip, float64(radix)))
		intDigits = append([]byte{digits[d]}, intDigits...)
		ip = math.Trunc(ip / float64(radix))
	}
	out := string(intDigits)
	if frac > 0 {
		out += "."
		for count := 0; frac > 0 && count < 52; count++ {
			frac *= float64(radix)
			d := int(math.Trunc(frac))
			out += string(digits[d])
			frac -= float64(d)
		}
	}
	if neg {
		out = "-" + out
	}
	return out
}
`;
