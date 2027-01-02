use crate::parser::{program, Expr, Stmt};
use crate::{format_value, OpError, RunError, RunResult, Value};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

pub fn apply_binary(op: &str, l: &Value, r: &Value) -> Result<Value, OpError> {
    use Value::*;
    Ok(match op {
        "==" => Bool(l == r),
        "!=" => Bool(l != r),
        "+" if matches!(l, Str(_)) || matches!(r, Str(_)) => Str(format_value(l) + &format_value(r)),
        "+" | "-" | "*" | "/" | "%" => {
            let (Int(a), Int(b)) = (l, r) else { return Err(OpError::TypeMismatch) };
            if *b == 0 && (op == "/" || op == "%") { return Err(OpError::DivisionByZero); }
            let v = match op {
                "+" => a.checked_add(*b),
                "-" => a.checked_sub(*b),
                "*" => a.checked_mul(*b),
                "/" => a.checked_div(*b),
                _ => a.checked_rem(*b),
            };
            Int(v.ok_or(OpError::Overflow)?)
        }
        "<" | "<=" | ">" | ">=" => {
            let o = match (l, r) {
                (Int(a), Int(b)) => a.cmp(b),
                (Str(a), Str(b)) => a.cmp(b),
                _ => return Err(OpError::TypeMismatch),
            };
            Bool(match op { "<" => o.is_lt(), "<=" => o.is_le(), ">" => o.is_gt(), _ => o.is_ge() })
        }
        _ => return Err(OpError::UnknownOperator),
    })
}

type Scope = Rc<RefCell<Frame>>;
struct Frame { vars: HashMap<String, Value>, parent: Option<Scope> }
fn child(p: &Scope) -> Scope { Rc::new(RefCell::new(Frame { vars: HashMap::new(), parent: Some(p.clone()) })) }
fn find(s: &Scope, n: &str) -> Option<Scope> {
    if s.borrow().vars.contains_key(n) { return Some(s.clone()); }
    let p = s.borrow().parent.clone();
    p.and_then(|p| find(&p, n))
}
fn truthy(v: &Value) -> bool { !matches!(v, Value::Nil | Value::Bool(false)) }

type Func = (Rc<(Vec<String>, Vec<Stmt>)>, Scope);
struct I { funcs: Vec<Func>, out: Vec<String>, steps: u64, max: u64, depth: usize }

impl I {
    fn step(&mut self) -> Result<(), RunError> {
        if self.steps >= self.max { return Err(RunError::StepLimit); }
        self.steps += 1;
        Ok(())
    }
    fn eval(&mut self, e: &Expr, s: &Scope) -> Result<Value, RunError> {
        Ok(match e {
            Expr::Lit(v) => v.clone(),
            Expr::Name(n) => {
                let f = find(s, n).ok_or_else(|| RunError::Undefined(n.clone()))?;
                let v = f.borrow().vars[n].clone();
                v
            }
            Expr::Neg(a) => match self.eval(a, s)? {
                Value::Int(i) => Value::Int(i.checked_neg().ok_or(RunError::Op(OpError::Overflow))?),
                _ => return Err(RunError::Op(OpError::TypeMismatch)),
            },
            Expr::Not(a) => Value::Bool(!truthy(&self.eval(a, s)?)),
            Expr::Bin(o, a, b) => {
                let l = self.eval(a, s)?;
                match o.as_str() {
                    "or" => if truthy(&l) { l } else { self.eval(b, s)? },
                    "and" => if truthy(&l) { self.eval(b, s)? } else { l },
                    _ => {
                        let r = self.eval(b, s)?;
                        apply_binary(o, &l, &r).map_err(RunError::Op)?
                    }
                }
            }
            Expr::Call(f, args) => {
                let f = self.eval(f, s)?;
                let mut vals = vec![];
                for a in args { vals.push(self.eval(a, s)?); }
                let Value::Func { id, .. } = f else { return Err(RunError::NotCallable) };
                let (def, env) = self.funcs[id].clone();
                if def.0.len() != vals.len() {
                    return Err(RunError::Arity { expected: def.0.len(), got: vals.len() });
                }
                if self.depth >= 64 { return Err(RunError::StackOverflow); }
                self.step()?;
                let scope = child(&env);
                for (p, v) in def.0.iter().zip(vals) { scope.borrow_mut().vars.insert(p.clone(), v); }
                self.depth += 1;
                let r = self.list(&def.1, &scope);
                self.depth -= 1;
                r?.unwrap_or(Value::Nil)
            }
        })
    }
    fn list(&mut self, v: &[Stmt], s: &Scope) -> Result<Option<Value>, RunError> {
        for x in v {
            if let Some(r) = self.exec(x, s)? { return Ok(Some(r)); }
        }
        Ok(None)
    }
    fn exec(&mut self, st: &Stmt, s: &Scope) -> Result<Option<Value>, RunError> {
        match st {
            Stmt::Let(n, e) => {
                let v = self.eval(e, s)?;
                s.borrow_mut().vars.insert(n.clone(), v);
            }
            Stmt::Set(n, e) => {
                let v = self.eval(e, s)?;
                let f = find(s, n).ok_or_else(|| RunError::Undefined(n.clone()))?;
                f.borrow_mut().vars.insert(n.clone(), v);
            }
            Stmt::Print(e) => {
                let v = self.eval(e, s)?;
                self.out.push(format_value(&v));
            }
            Stmt::Expr(e) => { self.eval(e, s)?; }
            Stmt::Return(e) => return Ok(Some(match e { Some(e) => self.eval(e, s)?, None => Value::Nil })),
            Stmt::Block(v) => return self.list(v, &child(s)),
            Stmt::If(c, a, b) => {
                if truthy(&self.eval(c, s)?) { return self.exec(a, s); }
                if let Some(b) = b { return self.exec(b, s); }
            }
            Stmt::While(c, b) => {
                while truthy(&self.eval(c, s)?) {
                    self.step()?;
                    if let Some(r) = self.exec(b, s)? { return Ok(Some(r)); }
                }
            }
            Stmt::Fn(n, def) => {
                let id = self.funcs.len();
                self.funcs.push((def.clone(), s.clone()));
                s.borrow_mut().vars.insert(n.clone(), Value::Func { name: n.clone(), id });
            }
        }
        Ok(None)
    }
}

pub fn run(src: &str, max_steps: u64) -> RunResult {
    let prog = match program(src) {
        Ok(p) => p,
        Err(e) => return RunResult { output: vec![], error: Some(RunError::Parse(e)) },
    };
    let mut i = I { funcs: vec![], out: vec![], steps: 0, max: max_steps, depth: 0 };
    let root = Rc::new(RefCell::new(Frame { vars: HashMap::new(), parent: None }));
    let error = i.list(&prog, &root).err();
    RunResult { output: i.out, error }
}
