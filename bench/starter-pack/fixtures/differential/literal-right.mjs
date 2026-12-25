// An emit of literal-pkg's serialize that computes what the package does.
export function serialize(name, opt) {
  let str = `${name}=`;
  if (opt?.sameSite) {
    const sameSite = typeof opt.sameSite === "string" ? opt.sameSite.toLowerCase() : opt.sameSite;
    if (sameSite === true || sameSite === "strict") str += "; SameSite=Strict";
    else if (sameSite === "lax") str += "; SameSite=Lax";
    else if (sameSite === "none") str += "; SameSite=None";
    else throw new TypeError("option sameSite is invalid");
  }
  return str;
}
