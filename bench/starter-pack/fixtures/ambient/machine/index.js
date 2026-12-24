// One function per rule of the ambient stage's machine check (#2348, the steward's ruling of
// 22:15 UTC 12-24). Each name says whether it is admitted (ok) or refused (no).
Object.defineProperty(exports, "__esModule", { value: true });
function noClockDeep(a, b) {
  if (a) {
    if (b) {
      if (a > 1) {
        if (b > 1) {
          if (a > 2) {
            return Date.now();
          }
        }
      }
    }
  }
  return 0;
}
function noClockInLoop(xs) {
  let t = 0;
  for (const x of xs) {
    t = t + (Date.now() - x);
  }
  return t;
}
function noClockNew() {
  return new Date().getTime();
}
function noClockGlobal() {
  return globalThis.Date.now();
}
function noRandomInCallback(xs) {
  return xs.map((x) => x + Math.random());
}
function noDateOfString(s) {
  return new Date(s).getTime();
}
function noDateOfParts(y, m, d) {
  return new Date(y, m, d).getTime();
}
function noDateParse(s) {
  return Date.parse(s);
}
function okDateOfNumber(n) {
  return new Date(n * 1000).toISOString();
}
function okDateUTC(y, m) {
  return new Date(Date.UTC(y, m)).getUTCDay();
}
function noLocaleDefault(n) {
  return n.toLocaleString();
}
function noLocaleFromArgument(n, options) {
  return n.toLocaleString(options.locale === true ? undefined : options.locale);
}
function okLocaleNamed(n) {
  return n.toLocaleString("de-DE");
}
function noCompareDefault(a, b) {
  return a.localeCompare(b);
}
function okCompareNamed(a, b) {
  return a.localeCompare(b, "de");
}
function noIntlDefault(n) {
  return new Intl.NumberFormat().format(n);
}
function okIntlNamed(n) {
  return new Intl.NumberFormat(["de", "en"]).format(n);
}
function okCollatorNamed(a, b) {
  return new Intl.Collator("de").compare(a, b);
}
function noDateTimeFormat(d) {
  return new Intl.DateTimeFormat("de").format(d);
}
function okPlain(a, b) {
  return a.trim() === b.trim();
}
function okToString(n) {
  return n.toString(16) + n.valueOf() + n.constructor.name;
}
exports.noClockDeep = noClockDeep;
exports.noClockInLoop = noClockInLoop;
exports.noClockNew = noClockNew;
exports.noClockGlobal = noClockGlobal;
exports.noRandomInCallback = noRandomInCallback;
exports.noDateOfString = noDateOfString;
exports.noDateOfParts = noDateOfParts;
exports.noDateParse = noDateParse;
exports.okDateOfNumber = okDateOfNumber;
exports.okDateUTC = okDateUTC;
exports.noLocaleDefault = noLocaleDefault;
exports.noLocaleFromArgument = noLocaleFromArgument;
exports.okLocaleNamed = okLocaleNamed;
exports.noCompareDefault = noCompareDefault;
exports.okCompareNamed = okCompareNamed;
exports.noIntlDefault = noIntlDefault;
exports.okIntlNamed = okIntlNamed;
exports.okCollatorNamed = okCollatorNamed;
exports.noDateTimeFormat = noDateTimeFormat;
exports.okPlain = okPlain;
exports.okToString = okToString;
