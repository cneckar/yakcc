use project::*;
use project::Value::{Bool, Int, Nil};

fn kw(s: &str) -> Token { Token::Keyword(s.into()) }
fn id(s: &str) -> Token { Token::Ident(s.into()) }
fn sy(s: &str) -> Token { Token::Symbol(s.into()) }
fn s(x: &str) -> Value { Value::Str(x.into()) }
fn lex(kind: LexErrorKind, line: usize, col: usize) -> Result<Vec<Token>, LexError> {
    Err(LexError { kind, line, col })
}
fn tree(x: &str) -> Result<String, ParseError> { Ok(x.into()) }
fn at(index: usize) -> Result<String, ParseError> { Err(ParseError::UnexpectedToken { index }) }
fn res(output: &[&str], error: Option<RunError>) -> RunResult {
    RunResult { output: output.iter().map(|x| x.to_string()).collect(), error }
}
fn err(src: &str) -> Option<RunError> { run(src, 1000).error }
fn ok(src: &str, out: &[&str]) {
    assert_eq!(run(src, 1000), res(out, None), "{src}");
}

#[test]
fn lexes_tokens() {
    assert_eq!(
        tokenize("let lets=Let<=-5!=_a; # $"),
        Ok(vec![kw("let"), id("lets"), sy("="), id("Let"), sy("<="), sy("-"), Token::Int(5), sy("!="), id("_a"), sy(";")])
    );
    assert_eq!(tokenize(r##""a#\n\t\"\\é""##), Ok(vec![Token::Str("a#\n\t\"\\é".into())]));
}

#[test]
fn lex_errors() {
    use LexErrorKind::*;
    assert_eq!(tokenize("\"é\" !"), lex(UnexpectedChar, 1, 5));
    assert_eq!(
        (tokenize("x\n 12ab"), tokenize(" 9223372036854775808 @")),
        (lex(InvalidNumber, 2, 2), lex(IntOverflow, 1, 2))
    );
    assert_eq!(
        (tokenize("a \"bc\nd\""), tokenize("\"ab\\")),
        (lex(UnterminatedString, 1, 3), lex(UnterminatedString, 1, 1))
    );
    assert_eq!(tokenize("\"a\\q"), lex(BadEscape, 1, 3));
}

#[test]
fn parses() {
    assert_eq!(
        parse("a or b and not not c == d; (1 - 2) - 3 % 4 * -5;"),
        tree("(expr (or a (and b (not (not (== c d)))))) (expr (- (- 1 2) (* (% 3 4) (neg 5))))")
    );
    assert_eq!(
        parse("- -f(1, nil)(); x = \"a\\n\\\"\";"),
        tree("(expr (neg (neg (call (call f 1 nil))))) (set x \"a\\n\\\"\")")
    );
    assert_eq!(
        parse("fn g() { return; } fn h(a, b) { return true; }"),
        tree("(fn g () (block (return))) (fn h (a b) (block (return true)))")
    );
    assert_eq!(
        parse("# c\n if a { } else if b { } else { } while true { { print false; } let y = 1; }"),
        tree("(if a (block) (if b (block) (block))) (while true (block (block (print false)) (let y 1)))")
    );
}

#[test]
fn parse_errors() {
    assert_eq!(
        (parse("1 < 2 < 3;"), parse("1 + not x;"), parse("f(1,);"), parse("f() = 2;")),
        (at(3), at(2), at(4), at(3))
    );
    assert_eq!(parse("{ print 1;"), Err(ParseError::UnexpectedEof));
    assert_eq!(parse(") $"), Err(ParseError::Lex(LexError { kind: LexErrorKind::UnexpectedChar, line: 1, col: 3 })));
}

#[test]
fn formats_values() {
    let values = [Nil, Bool(false), Int(-4), s("a\"\n"), Value::Func { name: "add".into(), id: 7 }];
    let shown: Vec<String> = values.iter().map(format_value).collect();
    assert_eq!(shown, ["nil", "false", "-4", "a\"\n", "<fn add>"]);
}

#[test]
fn binary_operators() {
    assert_eq!(apply_binary("+", &Nil, &s("!")), Ok(s("nil!")));
    assert_eq!(
        (apply_binary("+", &Bool(true), &Int(1)), apply_binary(">=", &Int(1), &s("1"))),
        (Err(OpError::TypeMismatch), Err(OpError::TypeMismatch))
    );
    assert_eq!(
        (apply_binary("/", &Int(-7), &Int(2)), apply_binary("%", &Int(-7), &Int(2))),
        (Ok(Int(-3)), Ok(Int(-1)))
    );
    assert_eq!(apply_binary("%", &Int(1), &Int(0)), Err(OpError::DivisionByZero));
    assert_eq!(
        (apply_binary("%", &Int(i64::MIN), &Int(-1)), apply_binary("*", &Int(i64::MAX), &Int(2))),
        (Err(OpError::Overflow), Err(OpError::Overflow))
    );
    assert_eq!(
        (apply_binary("==", &Int(1), &s("1")), apply_binary("<", &s("Z"), &s("a"))),
        (Ok(Bool(false)), Ok(Bool(true)))
    );
    assert_eq!(apply_binary("and", &Nil, &Nil), Err(OpError::UnknownOperator));
}

#[test]
fn env_scopes() {
    let mut e = Env::new();
    e.define("a", Int(1));
    e.push();
    let assigned = e.assign("a", Int(2));
    assert_eq!((assigned, e.pop(), e.get("a")), (true, true, Some(Int(2))));
    e.push();
    e.define("a", Nil);
    e.define("b", Nil);
    assert_eq!((e.depth(), e.get("a")), (2, Some(Nil)));
    e.pop();
    assert_eq!((e.get("b"), e.assign("b", Nil), e.get("b")), (None, false, None));
    assert_eq!((e.pop(), e.depth(), e.get("a")), (false, 1, Some(Int(2))));
}

#[test]
fn runs_programs() {
    ok(
        "print 0 and 2; print nil or \"d\"; print false and missing; print 1 or missing; print not \"\";",
        &["2", "d", "false", "1", "false"],
    );
    ok("let x = 1; { let x = x + 1; print x; } if x { x = 5; } print x; return; print 9;", &["2", "5"]);
    ok(
        "fn make() { let n = 0; fn inc() { n = n + 1; return n; } return inc; } let c = make(); c(); print c(); print c;",
        &["2", "<fn inc>"],
    );
    ok(
        "let v = \"global\"; fn show() { print v; } fn f() { let v = \"local\"; show(); } f(); v = \"changed\"; f();",
        &["global", "changed"],
    );
    ok(
        "fn f(n) { while true { if n > 2 { return n; } n = n + 1; } } print f(0); fn g() { } print g();",
        &["3", "nil"],
    );
    ok("fn m() { fn a() { } return a; } let p = m(); print p == p; print p == m();", &["true", "false"]);
}

#[test]
fn runtime_errors() {
    assert_eq!(run("print 1; print y;", 10), res(&["1"], Some(RunError::Undefined("y".into()))));
    assert_eq!(run("print 1; print (", 10), res(&[], Some(RunError::Parse(ParseError::UnexpectedEof))));
    assert_eq!(
        (err("z = 1 / 0;"), err("{ let q = 1; } q = 2;")),
        (Some(RunError::Op(OpError::DivisionByZero)), Some(RunError::Undefined("q".into())))
    );
    assert_eq!(
        (err("print -\"a\";"), err("print -(0 - 9223372036854775807 - 1);")),
        (Some(RunError::Op(OpError::TypeMismatch)), Some(RunError::Op(OpError::Overflow)))
    );
    assert_eq!(
        (err("let a = 1; a(missing);"), err("let a = 1; a();"), err("fn f(a) { } f(1, 2);")),
        (
            Some(RunError::Undefined("missing".into())),
            Some(RunError::NotCallable),
            Some(RunError::Arity { expected: 1, got: 2 })
        )
    );
}

#[test]
fn limits() {
    assert_eq!(run("while true { print \"a\"; }", 2), res(&["a", "a"], Some(RunError::StepLimit)));
    let calls = "fn f() { } let i = 0; while i < 2 { f(); i = i + 1; }";
    assert_eq!((run(calls, 4).error, run(calls, 3).error), (None, Some(RunError::StepLimit)));
    let down = "fn d(n) { if n > 1 { d(n - 1); } } ";
    ok(&format!("{down} d(64); d(64); print 1;"), &["1"]);
    assert_eq!(run(&format!("{down} d(65);"), 64).error, Some(RunError::StackOverflow));
}
