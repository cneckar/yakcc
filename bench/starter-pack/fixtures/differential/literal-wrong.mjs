// An emit of literal-pkg's serialize that is wrong on one case label only (the fault #2622 fixed:
// the join's start written into the shared variable before the arm read it).
export function serialize(name, opt) {
  let str = `${name}=`;
  if (opt?.sameSite) {
    const sameSite = typeof opt.sameSite === "string" ? opt.sameSite.toLowerCase() : opt.sameSite;
    if (sameSite === true || sameSite === "strict") str += "; SameSite=Strict";
    else if (sameSite === "lax") str += "; SameSite=Lax";
    else {
      const none = sameSite === "none";
      str = undefined;
      if (none) str += "; SameSite=None";
      else throw new TypeError("option sameSite is invalid");
    }
  }
  return str;
}
