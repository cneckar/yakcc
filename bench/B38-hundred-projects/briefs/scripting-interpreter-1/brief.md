# Pebble: the core of a small scripting language interpreter

Create a Rust library crate: `Cargo.toml` (package name `project`, edition 2021, no dependencies) and `src/lib.rs` (you may add other modules under `src/`). Use only the standard library. All the types and functions below must be public and exported from the crate root.

## Shared types

```rust
#[derive(Debug, Clone, PartialEq)]
pub enum Token { Int(i64), Str(String), Ident(String), Keyword(String), Symbol(String) }

#[derive(Debug, Clone, PartialEq)]
pub enum LexErrorKind { UnexpectedChar, UnterminatedString, BadEscape, InvalidNumber, IntOverflow }

#[derive(Debug, Clone, PartialEq)]
pub struct LexError { pub kind: LexErrorKind, pub line: usize, pub col: usize }

#[derive(Debug, Clone, PartialEq)]
pub enum ParseError { Lex(LexError), UnexpectedToken { index: usize }, UnexpectedEof }

#[derive(Debug, Clone, PartialEq)]
pub enum Value { Nil, Bool(bool), Int(i64), Str(String), Func { name: String, id: usize } }

#[derive(Debug, Clone, PartialEq)]
pub enum OpError { TypeMismatch, DivisionByZero, Overflow, UnknownOperator }

#[derive(Debug, Clone, PartialEq)]
pub enum RunError {
    Parse(ParseError),
    Undefined(String),
    Op(OpError),
    NotCallable,
    Arity { expected: usize, got: usize },
    StackOverflow,
    StepLimit,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RunResult { pub output: Vec<String>, pub error: Option<RunError> }
```

## 1. Lexer

`pub fn tokenize(src: &str) -> Result<Vec<Token>, LexError>`

- Space, tab, carriage return and newline separate tokens and are otherwise ignored. `#` starts a comment running to the end of the line (inside a string it is an ordinary character).
- Identifiers start with an ASCII letter or `_`, followed by ASCII letters, digits or `_`.
- The words `let fn if else while return true false nil and or not print` are `Keyword`s, never `Ident`s. Matching is case-sensitive and on the whole word.
- A number is a run of ASCII digits giving an `Int`. There is no sign: `-5` is `Symbol("-")`, `Int(5)`. If the digits are immediately followed by an ASCII letter or `_`, the error is `InvalidNumber`. Otherwise, if the value does not fit in `i64`, it is `IntOverflow`.
- Strings are enclosed in double quotes. The token holds the decoded text. The only escapes are `\n`, `\t`, `\"` and `\\`; a backslash followed by any other character is `BadEscape`. A string not closed before a newline or the end of input is `UnterminatedString` (this includes a backslash that is the last character of the line or input). Non-ASCII characters are allowed inside strings and comments.
- Symbols are `== != <= >= + - * / % < > = ( ) { } , ;`. The two-character ones take priority (`<=` is one token).
- Any other character, including a `!` not followed by `=`, is `UnexpectedChar`.
- The first error in source order is returned. `line` and `col` are 1-based, and `col` counts characters, not bytes. They point at: the offending character for `UnexpectedChar`; the opening quote for `UnterminatedString`; the backslash for `BadEscape`; the first digit for `InvalidNumber` and `IntOverflow`.

Examples:
- `tokenize("let x=10; # hi")` → `Ok([Keyword("let"), Ident("x"), Symbol("="), Int(10), Symbol(";")])`
- `tokenize("a<=\"q\\n\"")` (source text `a<="q\n"`) → `Ok([Ident("a"), Symbol("<="), Str("q" followed by a newline)])`
- `tokenize("x\n  @")` → `Err(LexError { kind: UnexpectedChar, line: 2, col: 3 })`
- `tokenize("12ab")` → `Err(LexError { kind: InvalidNumber, line: 1, col: 1 })`

## 2. Parser

`pub fn parse(src: &str) -> Result<String, ParseError>`

Parses a whole program and returns its syntax tree written as text.

Statements (a program is zero or more of them):
- `let NAME = expr ;`
- `NAME = expr ;` (assignment; only a bare name can be assigned to)
- `print expr ;`
- `if expr block`, optionally followed by `else block` or `else` and another `if` statement
- `while expr block`
- `fn NAME ( params ) block`, where params is empty or names separated by commas (no trailing comma)
- `return ;` or `return expr ;` (allowed anywhere a statement is)
- `block`, which is `{`, zero or more statements, `}`
- `expr ;`

Expressions, from loosest to tightest binding:
1. `or` (left associative)
2. `and` (left associative)
3. prefix `not` (may repeat)
4. `== != < <= > >=`, all on one level and **non-associative**: `a < b < c` is a syntax error
5. `+ -` (left associative)
6. `* / %` (left associative)
7. prefix `-` (may repeat)
8. calls: a primary followed by any number of `( args )`, args being empty or expressions separated by commas (no trailing comma)
9. primary: integer, string, `true`, `false`, `nil`, name, or `( expr )`

Consequently `not` cannot appear as an operand of a tighter operator: `1 + not x` is an error.

Output format. The program's statements are joined with single spaces (an empty program gives `""`).
- Integers in decimal; `true`, `false`, `nil` and names as themselves; strings in double quotes with newline, tab, `"` and `\` written back as `\n`, `\t`, `\"`, `\\`.
- Binary operators: `(OP left right)`, e.g. `(+ 1 2)`, `(and a b)`.
- Prefix minus: `(neg x)`. `not`: `(not x)`. Calls: `(call callee arg1 arg2)`, or `(call callee)` with no arguments. Parentheses used for grouping produce nothing of their own.
- Statements: `(let NAME e)`, `(set NAME e)`, `(print e)`, `(expr e)`, `(return)`, `(return e)`
- Blocks: `(block s1 s2)`, empty `(block)`
- `(if cond (block ...))`, or with an else part `(if cond (block ...) X)` where X is the else block or the nested `(if ...)`
- `(while cond (block ...))`
- `(fn NAME (a b) (block ...))`, with `()` for no parameters

Errors. The whole source is tokenized first, so any lexical error gives `ParseError::Lex`. Otherwise, `UnexpectedToken { index }` gives the 0-based position, in the token list, of the first token that cannot continue a valid program. If the tokens run out while more are required, the error is `UnexpectedEof`.

Examples:
- `parse("let x = 1 + 2 * -3;")` → `Ok("(let x (+ 1 (* 2 (neg 3))))")`
- `parse("if not a == b { f(1, \"s\"); } else { }")` → `Ok("(if (not (== a b)) (block (expr (call f 1 \"s\"))) (block))")`
- `parse("1 < 2 < 3;")` → `Err(UnexpectedToken { index: 3 })`
- `parse("print 1")` → `Err(UnexpectedEof)`

## 3. Value display

`pub fn format_value(value: &Value) -> String`

`Nil` → `nil`; booleans → `true` / `false`; integers in decimal; strings as their raw text (no quotes, no escaping); functions → `<fn NAME>`.

Examples: `format_value(&Value::Int(-4))` → `"-4"`; `format_value(&Value::Func { name: "add".into(), id: 0 })` → `"<fn add>"`.

## 4. Binary operators

`pub fn apply_binary(op: &str, left: &Value, right: &Value) -> Result<Value, OpError>`

`op` is one of `+ - * / % == != < <= > >=`. Anything else (including `and` and `or`) is `UnknownOperator`, whatever the operands.
- `+`: two integers add. If at least one side is a string, the result is the concatenation of both sides as shown by `format_value`, in order. Anything else is `TypeMismatch`.
- `- * / %`: integers only, else `TypeMismatch`. `/` truncates toward zero; the remainder of `%` takes the sign of the left side. A zero right side of `/` or `%` is `DivisionByZero`.
- An integer result that does not fit in `i64` is `Overflow`. `i64::MIN % -1` is also `Overflow`, like `i64::MIN / -1`.
- `==` and `!=` accept any values and never fail. Values of different types are unequal (`1` is not `"1"`). Two functions are equal exactly when they are equal as `Value`s.
- `< <= > >=`: two integers, or two strings (ordered by Unicode code points); anything else is `TypeMismatch`.

Examples: `apply_binary("+", &Value::Str("n=".into()), &Value::Int(3))` → `Ok(Value::Str("n=3".into()))`; `apply_binary("%", &Value::Int(-7), &Value::Int(2))` → `Ok(Value::Int(-1))`.

## 5. Scope stack

`pub struct Env` is a stack of scopes mapping names to values, with these methods:
- `pub fn new() -> Env`: one (global) scope.
- `pub fn push(&mut self)`: add an empty innermost scope.
- `pub fn pop(&mut self) -> bool`: remove the innermost scope and its names, returning `true`. The global scope is never removed; in that case return `false` and change nothing.
- `pub fn depth(&self) -> usize`: number of scopes (1 for a new `Env`).
- `pub fn define(&mut self, name: &str, value: Value)`: create or replace the name in the innermost scope.
- `pub fn get(&self, name: &str) -> Option<Value>`: the value from the innermost scope that has the name.
- `pub fn assign(&mut self, name: &str, value: Value) -> bool`: replace the value in the innermost scope that has the name and return `true`; if no scope has it, create nothing and return `false`.

Examples:
- `define("a", Int(1))`, `push()`, `assign("a", Int(2))` → `true`, `pop()` → `true`, `get("a")` → `Some(Int(2))`.
- `push()`, `define("b", Nil)`, `pop()`, `get("b")` → `None`; a further `pop()` → `false`.

## 6. Running programs

`pub fn run(src: &str, max_steps: u64) -> RunResult`

Parses and executes a program. `output` has one string per executed `print`, produced by `format_value`. Execution stops at the first error, which goes in `error`; output printed before it is kept. If the source does not parse, nothing runs and the error is `RunError::Parse`.

Evaluation rules:
- Operands, callees and arguments are evaluated left to right. Binary operators other than `and`/`or` behave as `apply_binary`, their failures becoming `RunError::Op`.
- `nil` and `false` are falsy; every other value (including `0` and `""`) is truthy. This applies to `if`, `while`, `not`, `and`, `or`.
- `and` and `or` short-circuit and yield one of their operands unchanged: `a or b` is `a` if `a` is truthy, else `b`; `a and b` is `a` if `a` is falsy, else `b`. `not` yields a boolean.
- Prefix `-` needs an integer (`Op(TypeMismatch)`); negating `i64::MIN` is `Op(Overflow)`.
- Reading or assigning a name that is not visible is `Undefined(name)`. For assignment, the right side is evaluated first. Assignment never creates a variable.
- `let` evaluates its expression and then creates (or replaces) the name in the current scope.
- Every block, including each execution of a `while` body, gets a new scope.
- `fn` creates a function value and binds it to its name in the current scope. Functions are ordinary values: they can be stored, passed and returned.
- Scoping is lexical: a function body sees the scopes surrounding its definition, not those of the caller. Those scopes are shared, not copied, so later changes to them are visible when the function runs, and the function can modify them. They stay alive after their block or call has ended. Each call creates one new scope holding both the parameters and the body's top-level `let`s.
- A call yields the value given by `return`, or `nil` after `return;` or on reaching the end of the body. `return` leaves the function even from inside loops. A `return` outside any function ends the program without error.
- Each execution of a `fn` statement creates a distinct function value: it equals itself, but no other.

After the callee and all arguments have been evaluated, a call is checked in this order:
1. callee is not a function → `NotCallable`
2. wrong number of arguments → `Arity { expected, got }`
3. the call would make more than 64 calls active at once → `StackOverflow`
4. the step limit (below)

Step limit: one step is counted for each function call that passes checks 1–3, and one each time a `while` body is about to execute (after its condition was truthy). Nothing else counts. If counting a step would make the total exceed `max_steps`, stop with `StepLimit` instead of executing that body.

Examples:
- `run("let i = 0; while i < 3 { print i; i = i + 1; }", 100)` → output `["0", "1", "2"]`, error `None`
- `run("fn make() { let n = 0; fn inc() { n = n + 1; return n; } return inc; } let c = make(); c(); print c(); print c;", 100)` → output `["2", "<fn inc>"]`, error `None`
- `run("print 1; print y;", 10)` → output `["1"]`, error `Some(Undefined("y"))`
- `run("while true { print \"a\"; }", 2)` → output `["a", "a"]`, error `Some(StepLimit)`
