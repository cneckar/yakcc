// SPDX-License-Identifier: Apache-2.0
// B16 held-out tasks: never used to choose an arm, a rule or an index, so the routing rules chosen
// on the main set (T-haiku's standards rule) meet tasks they were not tuned on. Brief specs, as the
// screened candidates (tasks-candidates.mjs); each ID task's expected values are checked against
// an independent implementation of its standard. Included in `tasks` when B16_HELDOUT=1.
const pick = (rng, xs) => xs[rng.int(xs.length)];
const DIGITS = [..."0123456789"];
const nat = (rng, k) => Array.from({ length: k }, () => pick(rng, DIGITS)).join("");
const d2 = (n) => String(n).padStart(2, "0");
const wrongDigit = (rng, d) => (d + 1 + rng.int(9)) % 10;
const VERSION = (rng) =>
  `${rng.int(3)}.${rng.int(4)}.${rng.int(4)}${rng.int(4) === 0 ? `-${pick(rng, ["alpha", "beta", "rc"])}.${rng.int(3)}` : ""}`;
const RANGE = (rng) =>
  pick(rng, [
    () => `^${VERSION(rng)}`,
    () => `~${VERSION(rng)}`,
    () => `${rng.int(3)}.x`,
    () => `>=${VERSION(rng)} <${VERSION(rng)}`,
    () => `${VERSION(rng)} - ${VERSION(rng)}`,
    () => `^${VERSION(rng)} || ~${VERSION(rng)}`,
    () => `>${VERSION(rng)}`,
    () => `<=${rng.int(3)}.${rng.int(4)}`,
  ])();
const iso7064 = (digits) => {
  let p = 10;
  for (const d of digits) {
    let t = (Number(d) + p) % 10;
    if (t === 0) t = 10;
    p = (t * 2) % 11;
  }
  return (11 - p) % 10;
};
const NIF = "TRWAGMYFPDXBNJZSQVHLCKE";

export const heldoutTasks = [
  {
    id: "range-comparators",
    family: "versioning",
    lib: { file: "semver-7.8.0/ranges/to-comparators.js", name: "toComparators" },
    spec: "Write `export function solve(range: string): string[][]` that returns an npm semver range as its comparator sets, as node-semver 7's `toComparators(range)` does: one array per `||` alternative, each of its primitive comparators as strings (`^1.2.3` gives `[['>=1.2.3', '<2.0.0-0']]`). Throw a TypeError for an invalid range.",
    referenceGlue: "export function solve(range: string) { return lib.toComparators(range); }",
    inputs: [["1.x || >=2.5.0 || 5.0.0 - 7.2.3"], ["^0.0.3"], ["~1.2.3-beta.2"], ["*"], ["nope"]],
    gen: (rng) => Array.from({ length: 30 }, () => [RANGE(rng)]),
  },
  {
    id: "outside-range",
    family: "versioning",
    lib: { file: "semver-7.8.0/ranges/outside.js", name: "outside" },
    spec: "Write `export function solve(version: string, range: string, hilo: '>' | '<'): boolean` that returns whether `version` is outside the npm semver range `range` in the direction `hilo` (above it for `>`, below it for `<`), as node-semver 7's `outside(version, range, hilo)` does.",
    referenceGlue:
      "export function solve(version: string, range: string, hilo: any) { return lib.outside(version, range, hilo); }",
    inputs: [
      ["2.0.0", "^1.2.3", ">"],
      ["1.0.0", "^1.2.3", "<"],
      ["1.5.0", "^1.2.3", ">"],
      ["3.0.0", "^1.2.3 || ^2", ">"],
    ],
    gen: (rng) =>
      Array.from({ length: 35 }, () => [VERSION(rng), RANGE(rng), pick(rng, [">", "<"])]),
  },
  {
    id: "satisfies-prerelease",
    family: "versioning",
    lib: { file: "semver-7.8.0/functions/satisfies.js", name: "satisfies" },
    spec: "Write `export function solve(version: string, range: string, includePrerelease: boolean): boolean` that returns whether `version` satisfies the npm semver range `range`, as node-semver 7's `satisfies(version, range, { includePrerelease })` does: without `includePrerelease`, a prerelease version satisfies a range only through a comparator with a prerelease on the same major.minor.patch.",
    referenceGlue:
      "export function solve(version: string, range: string, includePrerelease: boolean) { return lib.satisfies(version, range, { includePrerelease }); }",
    inputs: [
      ["1.3.0-beta.1", "^1.2.3", false],
      ["1.3.0-beta.1", "^1.2.3", true],
      ["2.0.0-0", "^1.2.3", true],
      ["1.2.3-rc.1", ">=1.2.3-beta", false],
    ],
    gen: (rng) => Array.from({ length: 35 }, () => [VERSION(rng), RANGE(rng), rng.int(2) === 0]),
  },
  {
    id: "clean-version",
    family: "versioning",
    lib: { file: "semver-7.8.0/functions/clean.js", name: "clean" },
    spec: "Write `export function solve(text: string): string | null` that cleans a version string as node-semver 7's `clean(text)` does: surrounding whitespace and a leading `=` or `v` removed, the version returned in its canonical form, or null if it is not a valid full version.",
    referenceGlue: "export function solve(text: string) { return lib.clean(text); }",
    inputs: [
      ["  =v1.2.3  "],
      ["v1.2"],
      ["1.2.3-beta+build"],
      ["~1.2.3"],
      ["1.2.3.4"],
      ["=1.2.3"],
      ["v01.2.3"],
    ],
    gen: (rng) =>
      Array.from({ length: 30 }, () => [
        `${pick(rng, ["", " ", "  ", "\t"])}${pick(rng, ["", "v", "=", "=v", "V"])}${VERSION(rng)}${pick(rng, ["", "+build.1", " ", ".1"])}`,
      ]),
  },
  {
    id: "uuid-v6-to-v1",
    family: "hashing",
    lib: { file: "uuid-11.1.1/dist/cjs-browser/v6ToV1.js", name: "v6ToV1" },
    spec: "Write `export function solve(uuid: string): string | null` that converts a version-6 UUID string (either case) to the version-1 UUID with the same timestamp, clock sequence and node, as RFC 9562 defines it, in lower case; null if `uuid` is not a UUID string with RFC 9562's variant.",
    referenceGlue:
      "export function solve(uuid: string) { try { return lib.v6ToV1(uuid); } catch { return null; } }",
    vectors: [
      {
        args: ["1ec9414c-232a-6b00-b3c8-9f6bdeced846"],
        returns: "c232ab00-9414-11ec-b3c8-9f6bdeced846",
        source: "RFC 9562 appendix A",
      },
    ],
    inputs: [
      ["1EC9414C-232A-6B00-B3C8-9F6BDECED846"],
      ["1ec9414c232a6b00b3c89f6bdeced846"],
      ["not a uuid"],
    ],
    gen: (rng) =>
      Array.from({ length: 25 }, () => {
        const h = (n) => Array.from({ length: n }, () => "0123456789abcdef"[rng.int(16)]).join("");
        const u = `${h(8)}-${h(4)}-6${h(3)}-${pick(rng, ["8", "9", "a", "b", "c"])}${h(3)}-${h(12)}`;
        return [rng.int(4) === 0 ? u.toUpperCase() : u];
      }),
  },
  {
    id: "cidr-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isIPRange.js", name: "isIPRange" },
    spec: "Write `export function solve(text: string, version?: 4 | 6): boolean` that returns true when `text` is an IP address range in CIDR notation (an address, a slash, a prefix length), IPv4 or IPv6 (or only the given version): the prefix length a decimal number with no leading zero, at most 32 for IPv4 and 128 for IPv6.",
    referenceGlue:
      "export function solve(text: string, version?: number) { return lib.isIPRange(text, version === undefined ? undefined : String(version)); }",
    inputs: [
      ["10.0.0.0/8"],
      ["10.0.0.0/08"],
      ["::1/128"],
      ["::1/129"],
      ["10.0.0.0/8", 6],
      ["fe80::/10", 6],
      ["1.2.3.4/32", 4],
      ["1.2.3.4/33"],
      ["1.2.3.4"],
    ],
    gen: (rng) =>
      Array.from({ length: 30 }, () => {
        const v4 = rng.int(2) === 0;
        const addr = v4
          ? Array.from({ length: 4 }, () => rng.int(rng.int(8) === 0 ? 300 : 256)).join(".")
          : pick(rng, ["::1", "2001:db8::", "fe80::1", "::", "2001:db8:0:0:0:0:2:1", "1::2::3"]);
        const len = rng.int(v4 ? 36 : 132);
        const pre = rng.int(8) === 0 ? `0${len}` : String(len);
        const ver = pick(rng, [undefined, undefined, 4, 6]);
        return ver === undefined ? [`${addr}/${pre}`] : [`${addr}/${pre}`, ver];
      }),
  },
  {
    id: "croatian-oib-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isTaxID.js", name: "isTaxID" },
    spec: "Write `export function solve(oib: string): boolean` that returns true when `oib` is a valid Croatian personal identification number (OIB), by its rules (11 digits and its check digit).",
    referenceGlue: "export function solve(oib: string) { return lib.isTaxID(oib, 'hr-HR'); }",
    inputs: [["94577403194"], ["94577403195"], ["9457740319"]],
    gen: (rng) =>
      Array.from({ length: 40 }, () => {
        const ten = nat(rng, 10);
        const c = iso7064(ten);
        return [`${ten}${rng.int(4) === 0 ? wrongDigit(rng, c) : c}`];
      }),
  },
  {
    id: "irish-pps-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isTaxID.js", name: "isTaxID" },
    spec: "Write `export function solve(pps: string): boolean` that returns true when `pps` is a valid Irish Personal Public Service number (PPS), by its rules (7 digits, a check letter, and an optional second letter, which counts in the check unless it is W). Choice: the check letter may be in either case, the second letter only in upper case.",
    referenceGlue: "export function solve(pps: string) { return lib.isTaxID(pps, 'en-IE'); }",
    inputs: [["1234567T"], ["1234567TW"], ["1234567FA"], ["1234567U"], ["123456T"]],
    gen: (rng) =>
      Array.from({ length: 40 }, () => {
        const seven = nat(rng, 7);
        const second = pick(rng, ["", "", "W", "A", "B", "H", "I"]);
        let sum = [...seven].reduce((a, c, i) => a + Number(c) * (8 - i), 0);
        if (second && second !== "W") sum += (second.charCodeAt(0) - 64) * 9;
        const r = sum % 23;
        let check = r === 0 ? "W" : String.fromCharCode(64 + r);
        if (rng.int(5) === 0)
          check = String.fromCharCode(65 + ((check.charCodeAt(0) - 64 + rng.int(20)) % 23));
        const pps = `${seven}${check}${second}`;
        return [rng.int(5) === 0 ? pps.toLowerCase() : pps];
      }),
  },
  {
    id: "belgian-national-number-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isTaxID.js", name: "isTaxID" },
    spec: "Write `export function solve(nn: string): boolean` that returns true when `nn` is a valid Belgian national register number (Rijksregisternummer), by its rules (an existing date of birth YYMMDD, a serial number, and the two check digits, which for people born from 2000 are computed with a 2 before the first nine digits); hyphens and slashes are ignored (dots are not: a number written with dots is invalid). Choices: the date is not checked when both its month and day are 00 (an unknown date), and numbers with a month offset (BIS numbers) are not accepted.",
    referenceGlue: "export function solve(nn: string) { return lib.isTaxID(nn, 'fr-BE'); }",
    inputs: [
      ["85073003328"],
      ["85.07.30-033.28"],
      ["85073003329"],
      ["17073003384"],
      ["00000000097"],
    ],
    gen: (rng) =>
      Array.from({ length: 45 }, () => {
        const yy = rng.int(100);
        const mm = rng.int(10) === 0 ? 0 : 1 + rng.int(12);
        const dd = rng.int(10) === 0 ? 0 : 1 + rng.int(rng.int(6) === 0 ? 31 : 28);
        const nine = `${d2(yy)}${d2(mm)}${d2(dd)}${nat(rng, 3)}`;
        const after2000 = rng.int(2) === 0;
        const c = 97 - (Number(`${after2000 ? "2" : ""}${nine}`) % 97);
        const cd = rng.int(5) === 0 ? (c + 1 + rng.int(90)) % 97 || 1 : c;
        const nn = `${nine}${d2(cd)}`;
        return [
          rng.int(4) === 0
            ? `${nn.slice(0, 2)}.${nn.slice(2, 4)}.${nn.slice(4, 6)}-${nn.slice(6, 9)}.${nn.slice(9)}`
            : nn,
        ];
      }),
  },
  {
    id: "slovenian-tax-number-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isTaxID.js", name: "isTaxID" },
    spec: "Write `export function solve(id: string): boolean` that returns true when `id` is a valid Slovenian tax number (davčna številka), by its rules (8 digits, the first not 0, and the modulus-11 check digit).",
    referenceGlue: "export function solve(id: string) { return lib.isTaxID(id, 'sl-SI'); }",
    inputs: [["15012557"], ["15012558"], ["05012557"]],
    gen: (rng) =>
      Array.from({ length: 40 }, () => {
        const seven = `${1 + rng.int(9)}${nat(rng, 6)}`;
        const r = 11 - ([...seven].reduce((a, c, i) => a + Number(c) * (8 - i), 0) % 11);
        if (r === 11) return [`${seven}${rng.int(10)}`];
        const c = r === 10 ? 0 : r;
        return [`${seven}${rng.int(4) === 0 ? wrongDigit(rng, c) : c}`];
      }),
  },
  {
    id: "spanish-nif-valid",
    family: "validation",
    lib: { file: "validator-13.15.35/lib/isTaxID.js", name: "isTaxID" },
    spec: "Write `export function solve(nif: string): boolean` that returns true when `nif` is a valid Spanish personal tax number: a DNI (digits and a check letter) or an NIE (X, Y or Z, 7 digits and a check letter), by their rules, letters in any case. Choices: a DNI of fewer than 8 digits is read with leading zeros, and the prefixes K, L and M are also accepted, read as 0.",
    referenceGlue: "export function solve(nif: string) { return lib.isTaxID(nif, 'es-ES'); }",
    inputs: [
      ["12345678Z"],
      ["X1234567L"],
      ["12345678A"],
      ["Y1234567X"],
      ["1234567L"],
      ["K1234567L"],
    ],
    gen: (rng) =>
      Array.from({ length: 40 }, () => {
        const nie = rng.int(3) === 0;
        const lead = nie ? pick(rng, ["X", "Y", "Z", "K"]) : "";
        const digits = nie ? nat(rng, 7) : nat(rng, rng.int(6) === 0 ? 7 : 8);
        const num = Number(`${nie ? { X: 0, Y: 1, Z: 2, K: 0 }[lead] : ""}${digits}`);
        let letter = NIF[num % 23];
        if (rng.int(5) === 0) letter = NIF[(num + 1 + rng.int(21)) % 23];
        const nif = `${lead}${digits}${letter}`;
        return [rng.int(5) === 0 ? nif.toLowerCase() : nif];
      }),
  },
];
