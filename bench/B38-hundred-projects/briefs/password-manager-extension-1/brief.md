# Password manager extension: core logic

Implement the logic behind a browser extension that detects login forms, fills saved credentials and offers to save new ones. There is no UI, browser API or storage: every function takes values and returns values.

Create `src/index.ts` and export the functions below from it (you may add other files under `src/`). Use TypeScript and only the standard library. The code is run directly by Node 22 with type stripping, so use only erasable syntax (no `enum`, `namespace` or constructor parameter properties) and give relative imports their `.ts` extension. No function may modify its arguments.

## Shared types

```ts
export interface Site { scheme: "http" | "https"; host: string; port: number | null }
export interface Credential { id: string; url: string; username: string; password: string; lastUsed: number }
```

Export both. Credential ids are unique. A larger `lastUsed` means used more recently.

## 1. `parseSite(url: string): Site | null`

Reads an absolute URL the way the standard `URL` class does. Returns `null` if it cannot be parsed or its scheme is not `http` or `https`.

- `host` is the lower-case hostname, without a port. One trailing dot is removed, then one leading `www.` is removed. Other subdomains are kept.
- `port` is `null` when the URL uses the scheme's default port (whether written or not), otherwise the port number.
- Path, query, fragment and any user info are ignored.

Examples:
- `parseSite("https://WWW.Example.com:443/login?x=1")` → `{ scheme: "https", host: "example.com", port: null }`
- `parseSite("http://app.example.com:8080")` → `{ scheme: "http", host: "app.example.com", port: 8080 }`
- `parseSite("ftp://example.com")` → `null`
- `parseSite("example.com")` → `null`

## 2. `matchCredentials(credentials: Credential[], pageUrl: string): Credential[]`

Returns the saved credentials that may be filled on the page, best first. Both the page URL and each credential's `url` are read with `parseSite`. If the page gives `null` the result is `[]`; credentials whose URL gives `null` are left out.

A credential matches when all of these hold:
- **Host:** the page host equals the saved host, or the page host is a subdomain of it (ends with `"." + savedHost`) and the saved host contains at least one dot. A credential saved for a subdomain is not offered on its parent or on a sibling. No public suffix list is used.
- **Scheme:** the schemes are equal, or the saved one is `http` and the page is `https`. An `https` credential is never offered on an `http` page.
- **Port:** the `port` values are equal (`null` equals only `null`).

Order, each rule breaking ties in the one before:
1. exact host before subdomain matches;
2. longer saved host first;
3. same scheme as the page before an `http`-to-`https` upgrade;
4. larger `lastUsed` first;
5. `id` ascending (plain string comparison).

Examples, with these credentials (username and password omitted):
`a = {id:"a", url:"https://example.com", lastUsed:1}`, `b = {id:"b", url:"https://login.example.com", lastUsed:0}`, `c = {id:"c", url:"http://example.com", lastUsed:9}`
- `matchCredentials([a, b, c], "https://login.example.com/x")` → `[b, a, c]`
- `matchCredentials([a, b, c], "http://example.com")` → `[c]`

## 3. `analyzeForm(fields: FormField[]): FormAnalysis`

```ts
export interface FormField { id: string; type: string; name?: string; autocomplete?: string; visible?: boolean }
export interface FormAnalysis {
  kind: "login" | "signup" | "password-change" | "username-only" | "none";
  usernameId: string | null;
  passwordId: string | null;     // the current password
  newPasswordId: string | null;  // the new password
}
```

Fields are given in page order. Fields with `visible: false` are ignored entirely (a missing `visible` means visible). `type` is compared case-insensitively. A *password field* has type `password`; a *text field* has type `text`, `email` or `tel`. Other fields are irrelevant. `autocomplete` is a whitespace-separated list of tokens, compared case-insensitively.

**No password field:** if a text field has the token `username`, the kind is `username-only` (the first step of a two-step login) and `usernameId` is the first such field. Otherwise the kind is `none` and `usernameId` is `null`. Both password ids are `null`.

**With password fields**, if at least one has the token `current-password` or `new-password`, password fields with neither token are disregarded when choosing the kind and the password ids. A field with both tokens counts as `new-password`. Then:
- both a current and a new one exist → `password-change`; `passwordId` is the first current, `newPasswordId` the first new;
- only new → `signup`; `newPasswordId` is the first new, `passwordId` is `null`;
- only current → `login`; `passwordId` is the first current, `newPasswordId` is `null`.

If no password field has either token, decide by how many there are:
- one → `login`, it is `passwordId`;
- two → `signup`, the first is `newPasswordId`, `passwordId` is `null`;
- three or more → `password-change`, the first is `passwordId`, the second `newPasswordId`.

**Username when there are password fields:**
1. the first text field anywhere in the form with the token `username`;
2. otherwise, among the text fields before the first password field (disregarded or not): the last one that has type `email` or whose `name` contains `user`, `email` or `login` (case-insensitive);
3. otherwise, the last text field before that first password field;
4. otherwise `null`.

Examples:
- `analyzeForm([{id:"u",type:"email"},{id:"p",type:"password"}])` → `{ kind:"login", usernameId:"u", passwordId:"p", newPasswordId:null }`
- `analyzeForm([{id:"o",type:"password",autocomplete:"current-password"},{id:"n",type:"password",autocomplete:"new-password"},{id:"r",type:"password",autocomplete:"new-password"}])` → `{ kind:"password-change", usernameId:null, passwordId:"o", newPasswordId:"n" }`

## 4. `decideSave(credentials: Credential[], submission: { url: string; username: string; password: string }): SaveDecision`

```ts
export type SaveDecision = { action: "none" } | { action: "add" } | { action: "update"; id: string };
```

Decides what to offer after a form is submitted. Return exactly these shapes, with no extra properties.

- An empty `password`, or a `url` for which `parseSite` gives `null`, → `none`.
- The candidates are `matchCredentials(credentials, submission.url)`.
- Usernames are compared after trimming surrounding whitespace and ignoring case. Passwords are compared exactly.
- If the submitted username is non-empty after trimming: consider the candidates with that username. If any has the submitted password → `none`; otherwise if there is at least one → `update` with the id of the first in match order; otherwise → `add`.
- If it is empty after trimming: if any candidate has the submitted password → `none`; otherwise if there is exactly one candidate → `update` it; otherwise → `add`.

Examples, with `saved = [{id:"1", url:"https://example.com", username:"Ann@x.io", password:"old", lastUsed:1}]`:
- `decideSave(saved, {url:"https://example.com/login", username:" ann@x.io", password:"new"})` → `{ action:"update", id:"1" }`
- `decideSave(saved, {url:"https://example.com", username:"bob", password:"old"})` → `{ action:"add" }`

## 5. `generatePassword(options: GenerateOptions, randomInt: (max: number) => number): string`

```ts
export interface GenerateOptions {
  length: number; lowercase: boolean; uppercase: boolean; digits: boolean; symbols: boolean;
  excludeAmbiguous?: boolean;
}
```

`randomInt(max)` returns an integer from `0` to `max - 1`.

The character sets, in this order, are: lowercase `a`–`z`, uppercase `A`–`Z`, digits `0`–`9`, symbols `!@#$%^&*-_=+?` (in exactly that order). Only enabled sets are used. With `excludeAmbiguous`, the characters `I`, `l`, `1`, `O`, `0`, `o` are removed from the sets (order otherwise unchanged).

Characters are produced one at a time from left to right, with exactly one `randomInt` call each. A set is *missing* while no character chosen so far belongs to it. If the number of positions still to fill (including this one) equals the number of missing sets, the pool is the missing sets joined in the order above; otherwise it is all enabled sets joined in that order. The character is `pool[randomInt(pool.length)]`.

Throw a `RangeError` if no set is enabled, or if `length` is not an integer, is less than the number of enabled sets, or is greater than 128.

Examples, with `o = {length:4, lowercase:true, uppercase:false, digits:true, symbols:false}`:
- `generatePassword(o, () => 0)` → `"aaa0"`
- `generatePassword(o, (max) => max - 1)` → `"999z"`

## 6. `auditPasswords(credentials: Credential[]): { id: string; issues: ("weak" | "reused")[] }[]`

Returns one entry for each credential that has at least one issue, in input order; `issues` lists `"weak"` before `"reused"`. Credentials with an empty password are skipped completely.

- **weak:** the password has fewer than 8 characters, or has fewer than 16 characters and uses fewer than 3 of these 4 classes: `a`–`z`, `A`–`Z`, `0`–`9`, anything else. Characters are counted as Unicode code points.
- **reused:** another credential has exactly the same password for a different site. Sites are compared by the `host` from `parseSite` only (scheme and port do not matter). A credential whose URL gives `null` counts as a different site from every other credential.

Examples:
- `auditPasswords([{id:"1", url:"https://a.com", username:"u", password:"abc", lastUsed:0}])` → `[{ id:"1", issues:["weak"] }]`
- With two credentials, ids `"1"` and `"2"`, at `https://a.com` and `https://b.com`, both with password `"Tr0ub4dor&3x"` → `[{ id:"1", issues:["reused"] }, { id:"2", issues:["reused"] }]`
