use crate::{tokenize, ParseError, Token, Value as V};
use std::rc::Rc;

pub enum Expr {
    Lit(V),
    Name(String),
    Neg(Box<Expr>),
    Not(Box<Expr>),
    Bin(String, Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Expr>),
}
pub enum Stmt {
    Let(String, Expr),
    Set(String, Expr),
    Print(Expr),
    Expr(Expr),
    Return(Option<Expr>),
    Block(Vec<Stmt>),
    If(Expr, Box<Stmt>, Option<Box<Stmt>>),
    While(Expr, Box<Stmt>),
    Fn(String, Rc<(Vec<String>, Vec<Stmt>)>),
}

struct P { t: Vec<Token>, i: usize }
type R<T> = Result<T, ParseError>;

impl P {
    fn fail<T>(&self) -> R<T> {
        Err(if self.i >= self.t.len() { ParseError::UnexpectedEof } else { ParseError::UnexpectedToken { index: self.i } })
    }
    fn is_at(&self, at: usize, s: &str) -> bool {
        matches!(self.t.get(at), Some(Token::Symbol(x) | Token::Keyword(x)) if x == s)
    }
    fn eat(&mut self, s: &str) -> bool {
        let y = self.is_at(self.i, s);
        if y { self.i += 1; }
        y
    }
    fn need(&mut self, s: &str) -> R<()> { if self.eat(s) { Ok(()) } else { self.fail() } }
    fn name(&mut self) -> R<String> {
        match self.t.get(self.i) {
            Some(Token::Ident(n)) => {
                let n = n.clone();
                self.i += 1;
                Ok(n)
            }
            _ => self.fail(),
        }
    }
    fn semi(&mut self) -> R<Expr> {
        let e = self.expr()?;
        self.need(";")?;
        Ok(e)
    }
    fn body(&mut self) -> R<Vec<Stmt>> {
        self.need("{")?;
        let mut v = vec![];
        while !self.eat("}") { v.push(self.stmt()?); }
        Ok(v)
    }
    fn stmt(&mut self) -> R<Stmt> {
        if self.eat("let") {
            let n = self.name()?;
            self.need("=")?;
            return Ok(Stmt::Let(n, self.semi()?));
        }
        if self.eat("print") { return Ok(Stmt::Print(self.semi()?)); }
        if self.eat("return") {
            if self.eat(";") { return Ok(Stmt::Return(None)); }
            return Ok(Stmt::Return(Some(self.semi()?)));
        }
        if self.eat("if") { return self.if_rest(); }
        if self.eat("while") {
            let c = self.expr()?;
            return Ok(Stmt::While(c, Box::new(Stmt::Block(self.body()?))));
        }
        if self.eat("fn") {
            let n = self.name()?;
            self.need("(")?;
            let mut ps = vec![];
            if !self.eat(")") {
                loop {
                    ps.push(self.name()?);
                    if !self.eat(",") { break; }
                }
                self.need(")")?;
            }
            return Ok(Stmt::Fn(n, Rc::new((ps, self.body()?))));
        }
        if self.is_at(self.i, "{") { return Ok(Stmt::Block(self.body()?)); }
        if matches!(self.t.get(self.i), Some(Token::Ident(_))) && self.is_at(self.i + 1, "=") {
            let n = self.name()?;
            self.i += 1;
            return Ok(Stmt::Set(n, self.semi()?));
        }
        Ok(Stmt::Expr(self.semi()?))
    }
    fn if_rest(&mut self) -> R<Stmt> {
        let c = self.expr()?;
        let then = Stmt::Block(self.body()?);
        let els = if self.eat("else") {
            Some(Box::new(if self.eat("if") { self.if_rest()? } else { Stmt::Block(self.body()?) }))
        } else {
            None
        };
        Ok(Stmt::If(c, Box::new(then), els))
    }
    fn expr(&mut self) -> R<Expr> { self.level(0) }
    fn level(&mut self, l: usize) -> R<Expr> {
        let ops: &[&str] = match l {
            0 => &["or"],
            1 => &["and"],
            2 => return if self.eat("not") { Ok(Expr::Not(Box::new(self.level(2)?))) } else { self.level(3) },
            3 => &["==", "!=", "<", "<=", ">", ">="],
            4 => &["+", "-"],
            5 => &["*", "/", "%"],
            _ => return self.unary(),
        };
        let mut e = self.level(l + 1)?;
        while let Some(op) = ops.iter().find(|o| self.is_at(self.i, o)) {
            self.i += 1;
            let r = self.level(l + 1)?;
            e = Expr::Bin(op.to_string(), Box::new(e), Box::new(r));
            if l == 3 { break; }
        }
        Ok(e)
    }
    fn unary(&mut self) -> R<Expr> {
        if self.eat("-") { return Ok(Expr::Neg(Box::new(self.unary()?))); }
        let mut e = match self.t.get(self.i).cloned() {
            Some(Token::Int(n)) => { self.i += 1; Expr::Lit(V::Int(n)) }
            Some(Token::Str(s)) => { self.i += 1; Expr::Lit(V::Str(s)) }
            Some(Token::Ident(n)) => { self.i += 1; Expr::Name(n) }
            _ => {
                if self.eat("true") { Expr::Lit(V::Bool(true)) }
                else if self.eat("false") { Expr::Lit(V::Bool(false)) }
                else if self.eat("nil") { Expr::Lit(V::Nil) }
                else if self.eat("(") { let e = self.expr()?; self.need(")")?; e }
                else { return self.fail(); }
            }
        };
        while self.eat("(") {
            let mut a = vec![];
            if !self.eat(")") {
                loop {
                    a.push(self.expr()?);
                    if !self.eat(",") { break; }
                }
                self.need(")")?;
            }
            e = Expr::Call(Box::new(e), a);
        }
        Ok(e)
    }
}

pub fn program(src: &str) -> R<Vec<Stmt>> {
    let mut p = P { t: tokenize(src).map_err(ParseError::Lex)?, i: 0 };
    let mut v = vec![];
    while p.i < p.t.len() { v.push(p.stmt()?); }
    Ok(v)
}

fn ex(e: &Expr) -> String {
    match e {
        Expr::Lit(V::Str(s)) => format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', "\\n").replace('\t', "\\t")),
        Expr::Lit(v) => crate::format_value(v),
        Expr::Name(n) => n.clone(),
        Expr::Neg(a) => format!("(neg {})", ex(a)),
        Expr::Not(a) => format!("(not {})", ex(a)),
        Expr::Bin(o, a, b) => format!("({o} {} {})", ex(a), ex(b)),
        Expr::Call(f, a) => format!("(call {}{})", ex(f), a.iter().map(|x| format!(" {}", ex(x))).collect::<String>()),
    }
}
fn block(v: &[Stmt]) -> String {
    format!("(block{})", v.iter().map(|s| format!(" {}", st(s))).collect::<String>())
}
fn st(s: &Stmt) -> String {
    match s {
        Stmt::Let(n, e) => format!("(let {n} {})", ex(e)),
        Stmt::Set(n, e) => format!("(set {n} {})", ex(e)),
        Stmt::Print(e) => format!("(print {})", ex(e)),
        Stmt::Expr(e) => format!("(expr {})", ex(e)),
        Stmt::Return(None) => "(return)".into(),
        Stmt::Return(Some(e)) => format!("(return {})", ex(e)),
        Stmt::Block(v) => block(v),
        Stmt::If(c, a, None) => format!("(if {} {})", ex(c), st(a)),
        Stmt::If(c, a, Some(b)) => format!("(if {} {} {})", ex(c), st(a), st(b)),
        Stmt::While(c, b) => format!("(while {} {})", ex(c), st(b)),
        Stmt::Fn(n, f) => format!("(fn {n} ({}) {})", f.0.join(" "), block(&f.1)),
    }
}

pub fn parse(src: &str) -> Result<String, ParseError> {
    Ok(program(src)?.iter().map(st).collect::<Vec<_>>().join(" "))
}
