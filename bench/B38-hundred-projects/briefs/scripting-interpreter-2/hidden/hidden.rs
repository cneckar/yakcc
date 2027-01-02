use project::Value::{Bool, Float, Int, List, Nil};
use project::*;

fn s(x: &str) -> Value { Value::Str(x.to_string()) }

// The brief allows 20 to 40 assertions, so related cases are grouped into one.

#[test]
fn diagnostics() {
    assert_eq!(render_diagnostic("let x = ;", 8, "expected expression"), "error: expected expression\n --> 1:9\nlet x = ;\n        ^");
    assert_eq!(render_diagnostic("a\n\tb $", 5, "bad char"), "error: bad char\n --> 2:4\n\tb $\n\t  ^");
    assert_eq!(render_diagnostic("ab\r\ncd", 3, "m"), "error: m\n --> 1:3\nab\n  ^");
    // inside a multi-byte char, then past the end
    assert_eq!(
        (render_diagnostic("é€x", 3, "m"), render_diagnostic("a\n", 99, "m")),
        ("error: m\n --> 1:2\né€x\n ^".to_string(), "error: m\n --> 2:1\n\n^".to_string())
    );
}

#[test]
fn escapes() {
    use EscapeErrorKind::*;
    let e = |pos, kind| Err(EscapeError { pos, kind });
    assert_eq!(unescape(r"a\tb\x41\u{e9}"), Ok("a\tbAé".to_string()));
    assert_eq!(unescape("a\\\n  \t\n b\\0\\'\\\"\\\\\\n\\r"), Ok("ab\0'\"\\\n\r".to_string()));
    assert_eq!(unescape(r"ok\q"), e(2, UnknownEscape));
    assert_eq!(unescape("é\\"), e(2, TrailingBackslash));
    assert_eq!((unescape(r"\x80\q"), unescape(r"\x4")), (e(0, BadHex), e(0, BadHex)));
    let bad = [r"\u{}", r"\u{d800}", r"\u{0000041}", r"\u41", r"\u{41", r"\u{110000}"];
    assert_eq!(bad.map(unescape), bad.map(|_| e(0, BadUnicode)));
}

#[test]
fn displaying() {
    assert_eq!(display(&Float(3.0)), "3.0");
    assert_eq!((display(&Float(-0.0)), display(&Float(1e21))), ("-0.0".to_string(), "1000000000000000000000.0".to_string()));
    assert_eq!(display(&List(vec![Float(f64::NAN), Float(f64::NEG_INFINITY), Float(0.1), Bool(true)])), "[nan, -inf, 0.1, true]");
    assert_eq!(display(&s("a\"\n")), "a\"\n");
    assert_eq!(display(&List(vec![Int(1), s("a\"b"), List(vec![]), Nil])), r#"[1, "a\"b", [], nil]"#);
    assert_eq!(display(&List(vec![List(vec![s("\\\n\t\r\0é")])])), r#"[["\\\n\t\r\0é"]]"#);
}

#[test]
fn operators() {
    let op = binary_op;
    assert_eq!((op("/", &Int(-7), &Int(2)), op("%", &Int(-7), &Int(2))), (Ok(Int(-3)), Ok(Int(-1))));
    assert_eq!(op("%", &Int(1), &Int(0)), Err(OpError::DivideByZero));
    assert_eq!(
        (op("%", &Int(i64::MIN), &Int(-1)), op("+", &Int(i64::MAX), &Int(1))),
        (Err(OpError::Overflow), Err(OpError::Overflow))
    );
    assert_eq!(
        (op("/", &Int(1), &Float(0.0)), op("+", &s("a"), &Int(1))),
        (Ok(Float(f64::INFINITY)), Err(OpError::TypeMismatch))
    );
    assert_eq!((op("*", &Int(3), &s("ab")), op("*", &s("ab"), &Int(-2))), (Ok(s("ababab")), Ok(s(""))));
    assert_eq!(op("+", &List(vec![Int(1)]), &List(vec![Nil])), Ok(List(vec![Int(1), Nil])));
    assert_eq!(
        (op("==", &List(vec![Int(1)]), &List(vec![Float(1.0)])), op("!=", &Float(f64::NAN), &Float(f64::NAN)), op("==", &Int(0), &Bool(false))),
        (Ok(Bool(true)), Ok(Bool(true)), Ok(Bool(false)))
    );
    assert_eq!(
        (op("<", &Int(9007199254740992), &Int(9007199254740993)), op("<", &s("Z"), &s("a"))),
        (Ok(Bool(true)), Ok(Bool(true)))
    );
    assert_eq!((op("<", &Nil, &Nil), op("^", &Nil, &Int(1))), (Err(OpError::TypeMismatch), Err(OpError::UnknownOp)));
}

#[test]
fn slicing() {
    assert_eq!(
        (slice_indices(5, Some(1), None, Some(2)), slice_indices(4, None, None, Some(-1))),
        (Ok(vec![1, 3]), Ok(vec![3, 2, 1, 0]))
    );
    assert_eq!(
        (slice_indices(4, None, Some(-1), Some(-1)), slice_indices(5, Some(-100), Some(-2), None)),
        (Ok(vec![]), Ok(vec![0, 1, 2]))
    );
    assert_eq!(slice_indices(3, Some(i64::MAX), Some(i64::MIN), Some(i64::MIN)), Ok(vec![2]));
    assert_eq!(slice_indices(0, None, None, Some(0)), Err(SliceError::ZeroStep));
}

#[test]
fn binding() {
    let p = |n: &str, d: Option<Value>, variadic| Param { name: n.into(), default: d, variadic };
    let n = |k: &str, v| (k.to_string(), v);
    let ps = [p("a", None, false), p("b", Some(Int(10)), false)];
    assert_eq!(bind_args(&ps, &[Int(1)], &[]), Ok(vec![Int(1), Int(10)]));
    assert_eq!(bind_args(&ps, &[], &[n("b", Int(2))]), Err(BindError::Missing("a".into())));
    assert_eq!(bind_args(&ps, &[Int(1), Int(2), Int(3)], &[n("zz", Nil)]), Err(BindError::TooManyPositional));
    assert_eq!(
        (bind_args(&ps, &[Int(1)], &[n("a", Nil), n("zz", Nil)]), bind_args(&ps, &[], &[n("b", Nil), n("b", Nil)])),
        (Err(BindError::Duplicate("a".into())), Err(BindError::Duplicate("b".into())))
    );
    let vs = [p("a", None, false), p("r", None, true)];
    assert_eq!(
        (bind_args(&vs, &[Int(1), Int(2), Int(3)], &[]), bind_args(&vs, &[], &[n("a", Nil)])),
        (Ok(vec![Int(1), List(vec![Int(2), Int(3)])]), Ok(vec![Nil, List(vec![])]))
    );
    assert_eq!(bind_args(&vs, &[], &[n("r", Nil)]), Err(BindError::UnknownName("r".into())));
}

#[test]
fn resolving() {
    use ScopeEvent::{Enter, Exit};
    let d = |n: &str| ScopeEvent::Declare(n.into());
    let u = |n: &str| ScopeEvent::Use(n.into());
    assert_eq!(resolve(&[d("x"), d("y"), Enter, u("y"), d("y"), u("y"), Exit]), Ok(vec![(1, 1), (0, 0)]));
    assert_eq!(resolve(&[u("z"), d("z")]), Err(ResolveError::Undefined("z".into())));
    assert_eq!(resolve(&[Enter, d("a"), Exit, Enter, d("b"), Enter, u("b"), Exit, Exit]), Ok(vec![(1, 0)]));
    assert_eq!(
        (resolve(&[Enter, d("a"), Exit, u("a")]), resolve(&[d("a"), d("a"), Exit])),
        (Err(ResolveError::Undefined("a".into())), Err(ResolveError::Redeclared("a".into())))
    );
    assert_eq!((resolve(&[Exit, Enter]), resolve(&[Enter])), (Err(ResolveError::UnbalancedExit), Err(ResolveError::Unclosed)));
}
