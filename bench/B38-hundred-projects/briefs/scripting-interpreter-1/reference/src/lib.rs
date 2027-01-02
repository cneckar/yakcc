mod interp;
mod lexer;
mod parser;
use std::collections::HashMap;

pub use interp::{apply_binary, run};
pub use lexer::tokenize;
pub use parser::parse;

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

pub fn format_value(value: &Value) -> String {
    match value {
        Value::Nil => "nil".into(),
        Value::Bool(b) => b.to_string(),
        Value::Int(i) => i.to_string(),
        Value::Str(s) => s.clone(),
        Value::Func { name, .. } => format!("<fn {name}>"),
    }
}

pub struct Env { scopes: Vec<HashMap<String, Value>> }

impl Env {
    #[allow(clippy::new_without_default)]
    pub fn new() -> Env { Env { scopes: vec![HashMap::new()] } }
    pub fn push(&mut self) { self.scopes.push(HashMap::new()) }
    pub fn pop(&mut self) -> bool {
        if self.scopes.len() == 1 { return false; }
        self.scopes.pop();
        true
    }
    pub fn depth(&self) -> usize { self.scopes.len() }
    pub fn define(&mut self, name: &str, value: Value) {
        self.scopes.last_mut().unwrap().insert(name.into(), value);
    }
    pub fn get(&self, name: &str) -> Option<Value> {
        self.scopes.iter().rev().find_map(|s| s.get(name).cloned())
    }
    pub fn assign(&mut self, name: &str, value: Value) -> bool {
        match self.scopes.iter_mut().rev().find_map(|s| s.get_mut(name)) {
            Some(slot) => { *slot = value; true }
            None => false,
        }
    }
}
