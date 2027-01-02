use crate::{LexError, LexErrorKind as K, Token};

pub fn tokenize(src: &str) -> Result<Vec<Token>, LexError> {
    let c: Vec<char> = src.chars().collect();
    let (mut i, mut line, mut start) = (0, 1, 0);
    let mut out = Vec::new();
    let word = |ch: char| ch.is_ascii_alphanumeric() || ch == '_';
    while i < c.len() {
        let ch = c[i];
        let err = |kind, at: usize| LexError { kind, line, col: at - start + 1 };
        if ch == '\n' {
            i += 1;
            line += 1;
            start = i;
        } else if ch == ' ' || ch == '\t' || ch == '\r' {
            i += 1;
        } else if ch == '#' {
            while i < c.len() && c[i] != '\n' { i += 1; }
        } else if word(ch) {
            let b = i;
            if ch.is_ascii_digit() {
                while i < c.len() && c[i].is_ascii_digit() { i += 1; }
                if i < c.len() && word(c[i]) { return Err(err(K::InvalidNumber, b)); }
                let s: String = c[b..i].iter().collect();
                out.push(Token::Int(s.parse().map_err(|_| err(K::IntOverflow, b))?));
            } else {
                while i < c.len() && word(c[i]) { i += 1; }
                let s: String = c[b..i].iter().collect();
                let kw = "let fn if else while return true false nil and or not print".split(' ').any(|k| k == s);
                out.push(if kw { Token::Keyword(s) } else { Token::Ident(s) });
            }
        } else if ch == '"' {
            let b = i;
            i += 1;
            let mut s = String::new();
            loop {
                match c.get(i) {
                    None | Some('\n') => return Err(err(K::UnterminatedString, b)),
                    Some('"') => break,
                    Some('\\') => {
                        s.push(match c.get(i + 1) {
                            Some('n') => '\n',
                            Some('t') => '\t',
                            Some('"') => '"',
                            Some('\\') => '\\',
                            None | Some('\n') => return Err(err(K::UnterminatedString, b)),
                            _ => return Err(err(K::BadEscape, i)),
                        });
                        i += 2;
                    }
                    Some(&x) => {
                        s.push(x);
                        i += 1;
                    }
                }
            }
            i += 1;
            out.push(Token::Str(s));
        } else {
            let two: String = c[i..(i + 2).min(c.len())].iter().collect();
            if ["==", "!=", "<=", ">="].contains(&two.as_str()) {
                out.push(Token::Symbol(two));
                i += 2;
            } else if "+-*/%<>=(){},;".contains(ch) {
                out.push(Token::Symbol(ch.to_string()));
                i += 1;
            } else {
                return Err(err(K::UnexpectedChar, i));
            }
        }
    }
    Ok(out)
}
