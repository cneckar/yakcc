// A cookie serializer's last attribute (as @tinyhttp/cookie 2.1.2 writes it): a switch over the
// option's value whose cases a random string never draws.
exports.serialize = function serialize(name, opt) {
  let str = `${name}=`;
  if (opt?.sameSite) {
    const sameSite = typeof opt.sameSite === "string" ? opt.sameSite.toLowerCase() : opt.sameSite;
    switch (sameSite) {
      case true:
      case "strict":
        str += "; SameSite=Strict";
        break;
      case "lax":
        str += "; SameSite=Lax";
        break;
      case "none":
        str += "; SameSite=None";
        break;
      default:
        throw new TypeError("option sameSite is invalid");
    }
  }
  return str;
};
