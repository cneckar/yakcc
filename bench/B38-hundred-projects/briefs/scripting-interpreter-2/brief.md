# Runtime support core for a small embeddable scripting language

Implement seven pieces of the interpreter's runtime support as a Rust library. Create `Cargo.toml` (package name `project`, edition 2021, no dependencies) and `src/lib.rs` (other modules under `src/` are allowed). Only the standard library may be used. Everything listed here must be `pub` at the crate root, with exactly these names, with public enum variants and struct fields. All functions are pure and must not panic on the inputs described.

## Shared type

```
enum Value { Nil, Bool(bool), Int(i64), Float(f64), Str(String), List(Vec<Value>) }
```

`Value` derives `Debug`, `Clone`, `PartialEq`. All other public types below derive `Debug`, `Clone`, `PartialEq` too.

## 1. Diagnostics

`render_diagnostic(source: &str, offset: usize, message: &str) -> String`

`offset` is a byte offset into `source`. If it exceeds the length, use the length. If it falls inside a multi-byte character, move it back to that character's start.

Lines are separated by `\n`. The line number of an offset is 1 plus the number of `\n` before it, so an offset pointing at a `\n` belongs to the line that `\n` ends. The line's text excludes the `\n`, and also excludes a `\r` immediately before that `\n`. An offset pointing at that `\r` or `\n` is treated as the position just after the last character of the line's text. The column is 1 plus the number of characters (not bytes) of the line before the offset.

The result is four lines joined by `\n`, with no trailing newline:

1. `error: {message}`
2. ` --> {line}:{column}` (one leading space)
3. the line's text
4. a caret line: for each character of the line before the offset, a tab if that character is a tab, otherwise one space; then `^`

Examples:
- `("let x = ;", 8, "expected expression")` → `"error: expected expression\n --> 1:9\nlet x = ;\n        ^"`
- `("a\n\tb $", 5, "bad char")` → `"error: bad char\n --> 2:4\n\tb $\n\t  ^"`

## 2. String literal escapes

`unescape(body: &str) -> Result<String, EscapeError>`

`body` is the text between a literal's quotes. `struct EscapeError { pos: usize, kind: EscapeErrorKind }`, where `enum EscapeErrorKind { TrailingBackslash, UnknownEscape, BadHex, BadUnicode }`. `pos` is the byte index in `body` of the backslash that starts the bad escape. Only the first error is reported.

Characters other than backslash are copied unchanged. Escapes:
- `\n`, `\t`, `\r`, `\0` (NUL), `\\`, `\"`, `\'`
- `\xHH`: exactly two hex digits (either case) with value at most 0x7F. Anything else (too few digits, a non-hex digit, value above 0x7F) is `BadHex`.
- `\u{H...}`: 1 to 6 hex digits in braces, naming a Unicode scalar value. A missing opening or closing brace, no digits, more than 6 digits, a non-hex digit, a surrogate or a value above 0x10FFFF is `BadUnicode`.
- Backslash followed by a newline (`\n` character): removes the backslash, the newline, and every space, tab and newline that directly follows.
- A backslash as the last character is `TrailingBackslash`. A backslash followed by anything else is `UnknownEscape`.

Examples:
- `r"a\tb\x41\u{e9}"` → `Ok("a\tbAé")`
- `r"ok\q"` → `Err(EscapeError { pos: 2, kind: UnknownEscape })`

## 3. Displaying values

`display(value: &Value) -> String` is what the language's `print` shows.

- `Nil` → `nil`; booleans → `true` / `false`; integers in decimal.
- Floats: NaN → `nan`; infinities → `inf` / `-inf`. Finite floats use the shortest decimal digits that read back as the same value, never exponent notation, and always contain a decimal point: whole values end in `.0` (negative zero is `-0.0`).
- A string that is the value itself is shown as is. A string anywhere inside a list is wrapped in double quotes, with backslash, double quote, newline, tab, carriage return and NUL written as `\\`, `\"`, `\n`, `\t`, `\r`, `\0`. All other characters are unchanged.
- Lists: `[`, the items joined by `, `, then `]`.

Examples:
- `Float(3.0)` → `3.0`
- `List([Int(1), Str(a"b), List([]), Nil])` → `[1, "a\"b", [], nil]` (these are the literal output characters)

## 4. Binary operators

`binary_op(op: &str, left: &Value, right: &Value) -> Result<Value, OpError>`

`enum OpError { UnknownOp, TypeMismatch, DivideByZero, Overflow }`. The operators are `+ - * / % == != <`. Any other `op` is `UnknownOp`, whatever the operands.

- Int with Int, `+ - * / %`: the result is `Int`. `/` truncates toward zero; `%` takes the sign of the left operand. A zero right operand of `/` or `%` is `DivideByZero`. A result that does not fit in `i64` is `Overflow`; `i64::MIN / -1` and `i64::MIN % -1` are both `Overflow`.
- Int with Float, or Float with Float, `+ - * / %`: both become `f64` and the result is `Float`, following IEEE rules (dividing by zero gives an infinity or NaN, not an error). `%` takes the sign of the left operand.
- `+` also concatenates Str with Str and List with List.
- `*` also repeats a string: `Str * Int` or `Int * Str`. A count of zero or less gives the empty string.
- `==` and `!=` accept any two values and return `Bool`. Int and Float are equal if equal as `f64`. Lists are equal if they have the same length and their items are equal by these same rules. NaN is not equal to anything. Values of otherwise different types are unequal.
- `<` returns `Bool` for two numbers (Int/Float in any mix; Int with Int compares exactly; any comparison with NaN is false) or two strings (ordered by code points). Anything else is `TypeMismatch`.
- Every other operand combination is `TypeMismatch`.

Examples:
- `("/", Int(-7), Int(2))` → `Ok(Int(-3))`
- `("+", Str(a), Int(1))` → `Err(TypeMismatch)`

## 5. Slicing

`slice_indices(len: usize, start: Option<i64>, stop: Option<i64>, step: Option<i64>) -> Result<Vec<usize>, SliceError>`

Returns the indices selected by `seq[start:stop:step]` on a sequence of length `len`, in visiting order. `enum SliceError { ZeroStep }`.

`step` defaults to 1; 0 is `ZeroStep` (even if `len` is 0). A given negative `start` or `stop` has `len` added to it once. Then, for a positive step, given bounds are clamped to `0..=len`, and the defaults are start 0, stop `len`. For a negative step, given bounds are clamped to `-1..=len-1`, and the defaults are start `len-1`, stop "before index 0" (this default is not affected by the negative-index rule, whereas an explicit `-1` means the last element). Indices go from start by step while below stop (positive step) or above stop (negative step). Any `i64` value, including the extremes, is valid for all three.

Examples:
- `(5, Some(1), None, Some(2))` → `Ok(vec![1, 3])`
- `(4, None, None, Some(-1))` → `Ok(vec![3, 2, 1, 0])`

## 6. Argument binding

`bind_args(params: &[Param], positional: &[Value], named: &[(String, Value)]) -> Result<Vec<Value>, BindError>`

`struct Param { name: String, default: Option<Value>, variadic: bool }`. `enum BindError { TooManyPositional, UnknownName(String), Duplicate(String), Missing(String) }`.

Parameter names are unique. At most one parameter is variadic; it is always last and has no default. On success the result holds one value per parameter, in parameter order.

- Positional arguments fill the non-variadic parameters left to right. Extra ones are collected, in order, into a `List` for the variadic parameter (an empty list if there are none). With no variadic parameter, extras are `TooManyPositional`.
- Named arguments fill parameters by name. A name matching no parameter, or matching the variadic one, is `UnknownName`. A name already filled (positionally or by an earlier named argument) is `Duplicate`.
- Unfilled non-variadic parameters take their default; one without a default is `Missing`.

Error precedence: `TooManyPositional` first; then the first bad named argument in the order given; then the first missing parameter in parameter order.

Examples, with parameters `a` (no default) and `b` (default `Int(10)`):
- positional `[Int(1)]`, no named → `Ok(vec![Int(1), Int(10)])`
- no positional, named `[(b, Int(2))]` → `Err(Missing(a))`

## 7. Scope resolution

`resolve(events: &[ScopeEvent]) -> Result<Vec<(usize, usize)>, ResolveError>`

`enum ScopeEvent { Enter, Exit, Declare(String), Use(String) }`. `enum ResolveError { Redeclared(String), Undefined(String), UnbalancedExit, Unclosed }`.

A global scope is open at the start. `Enter` opens a nested scope and `Exit` closes the innermost one; trying to close the global scope is `UnbalancedExit`. `Declare` adds a name to the innermost scope; declaring a name already in that same scope is `Redeclared` (shadowing an outer name is allowed). Each `Use` refers to the nearest scope, innermost outward, that has **already** declared the name; if none has, it is `Undefined`.

The result has one `(depth, slot)` per `Use`, in order. `depth` is the number of scopes outward from the innermost (0 = innermost). `slot` is the name's zero-based declaration position within its scope. A closed scope's names are gone; a later sibling scope starts again at slot 0.

Events are processed in order and the first error is returned. If all events succeed but a nested scope is still open, the result is `Unclosed`.

Examples (names written without quotes or `String` conversion):
- `[Declare(x), Declare(y), Enter, Use(y), Declare(y), Use(y), Exit]` → `Ok(vec![(1, 1), (0, 0)])`
- `[Use(z), Declare(z)]` → `Err(Undefined(z))`
