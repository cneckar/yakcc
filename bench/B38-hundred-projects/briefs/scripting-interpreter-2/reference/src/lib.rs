#[derive(Debug, Clone, PartialEq)]
pub enum Value { Nil, Bool(bool), Int(i64), Float(f64), Str(String), List(Vec<Value>) }

pub fn render_diagnostic(source: &str, offset: usize, message: &str) -> String {
    let mut off = offset.min(source.len());
    while !source.is_char_boundary(off) { off -= 1; }
    let start = source[..off].rfind('\n').map_or(0, |i| i + 1);
    let line = source[..off].matches('\n').count() + 1;
    let text = match source[start..].find('\n') {
        Some(i) => { let t = &source[start..start + i]; t.strip_suffix('\r').unwrap_or(t) }
        None => &source[start..],
    };
    let before = &text[..(off - start).min(text.len())];
    let pad: String = before.chars().map(|c| if c == '\t' { '\t' } else { ' ' }).collect();
    format!("error: {message}\n --> {line}:{}\n{text}\n{pad}^", before.chars().count() + 1)
}

#[derive(Debug, Clone, PartialEq)]
pub enum EscapeErrorKind { TrailingBackslash, UnknownEscape, BadHex, BadUnicode }
#[derive(Debug, Clone, PartialEq)]
pub struct EscapeError { pub pos: usize, pub kind: EscapeErrorKind }

pub fn unescape(body: &str) -> Result<String, EscapeError> {
    use EscapeErrorKind::*;
    let mut out = String::new();
    let mut it = body.char_indices().peekable();
    while let Some((pos, c)) = it.next() {
        if c != '\\' { out.push(c); continue; }
        let err = |kind| EscapeError { pos, kind };
        let (_, e) = it.next().ok_or_else(|| err(TrailingBackslash))?;
        match e {
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            '0' => out.push('\0'),
            '\\' | '"' | '\'' => out.push(e),
            'x' => {
                let mut v = 0;
                for _ in 0..2 {
                    let d = it.next().and_then(|(_, c)| c.to_digit(16)).ok_or_else(|| err(BadHex))?;
                    v = v * 16 + d;
                }
                if v > 0x7f { return Err(err(BadHex)); }
                out.push(v as u8 as char);
            }
            'u' => {
                if it.next().map(|x| x.1) != Some('{') { return Err(err(BadUnicode)); }
                let (mut v, mut n) = (0u32, 0);
                loop {
                    let c = it.next().ok_or_else(|| err(BadUnicode))?.1;
                    if c == '}' { break; }
                    n += 1;
                    if n > 6 { return Err(err(BadUnicode)); }
                    v = v * 16 + c.to_digit(16).ok_or_else(|| err(BadUnicode))?;
                }
                if n == 0 { return Err(err(BadUnicode)); }
                out.push(char::from_u32(v).ok_or_else(|| err(BadUnicode))?);
            }
            '\n' => while it.next_if(|&(_, c)| matches!(c, ' ' | '\t' | '\n')).is_some() {},
            _ => return Err(err(UnknownEscape)),
        }
    }
    Ok(out)
}

pub fn display(value: &Value) -> String {
    match value { Value::Str(s) => s.clone(), v => nested(v) }
}

fn nested(v: &Value) -> String {
    match v {
        Value::Nil => "nil".into(),
        Value::Bool(b) => b.to_string(),
        Value::Int(i) => i.to_string(),
        Value::Float(f) if f.is_nan() => "nan".into(),
        Value::Float(f) => {
            let mut s = f.to_string();
            if f.is_finite() && !s.contains('.') { s.push_str(".0"); }
            s
        }
        Value::Str(s) => {
            let mut o = String::from("\"");
            for c in s.chars() {
                match c {
                    '\\' => o.push_str("\\\\"),
                    '"' => o.push_str("\\\""),
                    '\n' => o.push_str("\\n"),
                    '\t' => o.push_str("\\t"),
                    '\r' => o.push_str("\\r"),
                    '\0' => o.push_str("\\0"),
                    c => o.push(c),
                }
            }
            o.push('"');
            o
        }
        Value::List(l) => format!("[{}]", l.iter().map(nested).collect::<Vec<_>>().join(", ")),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum OpError { UnknownOp, TypeMismatch, DivideByZero, Overflow }

fn num(v: &Value) -> Option<f64> {
    match v { Value::Int(i) => Some(*i as f64), Value::Float(f) => Some(*f), _ => None }
}

fn eq(a: &Value, b: &Value) -> bool {
    use Value::*;
    match (a, b) {
        (Int(x), Int(y)) => x == y,
        (List(x), List(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| eq(a, b)),
        _ => match (num(a), num(b)) { (Some(x), Some(y)) => x == y, _ => a == b },
    }
}

pub fn binary_op(op: &str, left: &Value, right: &Value) -> Result<Value, OpError> {
    use OpError::*;
    use Value::*;
    match op {
        "==" => return Ok(Bool(eq(left, right))),
        "!=" => return Ok(Bool(!eq(left, right))),
        "<" => return match (left, right) {
            (Int(a), Int(b)) => Ok(Bool(a < b)),
            (Str(a), Str(b)) => Ok(Bool(a < b)),
            _ => match (num(left), num(right)) {
                (Some(a), Some(b)) => Ok(Bool(a < b)),
                _ => Err(TypeMismatch),
            },
        },
        "+" | "-" | "*" | "/" | "%" => {}
        _ => return Err(UnknownOp),
    }
    match (op, left, right) {
        (_, Int(a), Int(b)) => {
            if (op == "/" || op == "%") && *b == 0 { return Err(DivideByZero); }
            match op {
                "+" => a.checked_add(*b),
                "-" => a.checked_sub(*b),
                "*" => a.checked_mul(*b),
                "/" => a.checked_div(*b),
                _ => a.checked_rem(*b),
            }.map(Int).ok_or(Overflow)
        }
        ("+", Str(a), Str(b)) => Ok(Str(format!("{a}{b}"))),
        ("+", List(a), List(b)) => Ok(List(a.iter().chain(b).cloned().collect())),
        ("*", Str(s), Int(n)) | ("*", Int(n), Str(s)) => Ok(Str(s.repeat((*n).max(0) as usize))),
        _ => {
            let (a, b) = num(left).zip(num(right)).ok_or(TypeMismatch)?;
            Ok(Float(match op { "+" => a + b, "-" => a - b, "*" => a * b, "/" => a / b, _ => a % b }))
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SliceError { ZeroStep }

pub fn slice_indices(len: usize, start: Option<i64>, stop: Option<i64>, step: Option<i64>) -> Result<Vec<usize>, SliceError> {
    let step = step.unwrap_or(1) as i128;
    if step == 0 { return Err(SliceError::ZeroStep); }
    let n = len as i128;
    let (lo, hi) = if step > 0 { (0, n) } else { (-1, n - 1) };
    let fix = |v: i64| { let v = v as i128; (if v < 0 { v + n } else { v }).clamp(lo, hi) };
    let mut i = start.map(fix).unwrap_or(if step > 0 { 0 } else { n - 1 });
    let end = stop.map(fix).unwrap_or(if step > 0 { n } else { -1 });
    let mut out = Vec::new();
    while (step > 0 && i < end) || (step < 0 && i > end) {
        out.push(i as usize);
        i += step;
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Param { pub name: String, pub default: Option<Value>, pub variadic: bool }
#[derive(Debug, Clone, PartialEq)]
pub enum BindError { TooManyPositional, UnknownName(String), Duplicate(String), Missing(String) }

pub fn bind_args(params: &[Param], positional: &[Value], named: &[(String, Value)]) -> Result<Vec<Value>, BindError> {
    let var = params.last().map_or(false, |p| p.variadic);
    let fixed = params.len() - var as usize;
    if positional.len() > fixed && !var { return Err(BindError::TooManyPositional); }
    let mut slots: Vec<Option<Value>> = vec![None; fixed];
    for (s, v) in slots.iter_mut().zip(positional) { *s = Some(v.clone()); }
    for (name, v) in named {
        let i = params[..fixed].iter().position(|p| &p.name == name)
            .ok_or_else(|| BindError::UnknownName(name.clone()))?;
        if slots[i].is_some() { return Err(BindError::Duplicate(name.clone())); }
        slots[i] = Some(v.clone());
    }
    let mut out = Vec::new();
    for (s, p) in slots.into_iter().zip(params) {
        out.push(s.or_else(|| p.default.clone()).ok_or_else(|| BindError::Missing(p.name.clone()))?);
    }
    if var { out.push(Value::List(positional.iter().skip(fixed).cloned().collect())); }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq)]
pub enum ScopeEvent { Enter, Exit, Declare(String), Use(String) }
#[derive(Debug, Clone, PartialEq)]
pub enum ResolveError { Redeclared(String), Undefined(String), UnbalancedExit, Unclosed }

pub fn resolve(events: &[ScopeEvent]) -> Result<Vec<(usize, usize)>, ResolveError> {
    let mut scopes: Vec<Vec<&str>> = vec![vec![]];
    let mut out = Vec::new();
    for e in events {
        match e {
            ScopeEvent::Enter => scopes.push(vec![]),
            ScopeEvent::Exit => {
                if scopes.len() == 1 { return Err(ResolveError::UnbalancedExit); }
                scopes.pop();
            }
            ScopeEvent::Declare(n) => {
                let s = scopes.last_mut().unwrap();
                if s.contains(&n.as_str()) { return Err(ResolveError::Redeclared(n.clone())); }
                s.push(n);
            }
            ScopeEvent::Use(n) => out.push(
                scopes.iter().rev().enumerate()
                    .find_map(|(d, s)| s.iter().position(|x| x == n).map(|i| (d, i)))
                    .ok_or_else(|| ResolveError::Undefined(n.clone()))?,
            ),
        }
    }
    if scopes.len() > 1 { return Err(ResolveError::Unclosed); }
    Ok(out)
}
