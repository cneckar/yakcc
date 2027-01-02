// SPDX-License-Identifier: Apache-2.0
// Held-out set 8 (#2347; the draw rule, #2347 01-02 04:01, set 7's written order): drawn on the refilled pack
// of 329 roots (#2974), by lane:c. 10 fit tasks a pinned module does as asked (6 not by-hand-sized, at most
// two a package, from 4 or more packages; 4 by-hand-sized, the first unused in admitted.json's order from
// other packages) and 6 none tasks, every one a near variant of a drawn root. No task, module or job of
// sets 1-7. Each task was written by a fresh subagent given only its root's published package and the rule
// page (README); arguments and answers are B12's tagged values.
export const frozen = {
  commit: "82ecc80e",
  pin: "starter-pack-2027-01-02-6f71eb6ec924",
  roots: 329,
};

export const tasks = [
  {
    id: "split-iban-into-national-account-blocks",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "iban-ts@1.0.1/src/index.ts#toBBAN",
      name: "toBBAN",
    },
    spec: 'Write `export function solve(iban: string, separator?: string): string | undefined` that takes an IBAN and returns its national account number (the BBAN, everything after the 2-letter country code and the 2 check digits), split into the country\'s national blocks and joined with `separator` (default a single space `" "`; an empty string joins the blocks with nothing).\n\nRules:\n- First normalize the input: remove every character that is not an ASCII letter or digit (spaces, dashes, etc.), then uppercase it.\n- The first two characters of the normalized text are the country code. The next two (check digits) are skipped and NOT verified: a wrong check number still gives the blocks.\n- The rest must match the country\'s layout exactly: the total IBAN length must be right and each block must have exactly the stated number of characters of the stated kind (digits = 0-9, letters = A-Z, alphanumeric = 0-9 or A-Z). If it does not match (too short, too long, or a wrong kind of character in a block), return `undefined`.\n- If the country code is not an IBAN country (for example `XX` or `ZZ`), throw an error. If `iban` is not a string, throw an error.\n\nBlock layouts (IBAN length in parentheses):\n- DE (22): 8 digits, 10 digits\n- GB (22): 4 letters, 6 digits, 8 digits\n- BE (16): 3 digits, 7 digits, 2 digits\n- FR (27): 5 digits, 5 digits, 11 alphanumeric, 2 digits\n- NL (18): 4 letters, 10 digits\n- ES (24): 4 digits, 4 digits, 1 digit, 1 digit, 10 digits\n- IT (27): 1 letter, 5 digits, 5 digits, 12 alphanumeric\n\nExamples:\n- `solve("DE89370400440532013000")` returns `"37040044 0532013000"`\n- `solve("gb29 nwbk 6016 1331 9268 19", "-")` returns `"NWBK-601613-31926819"`\n- `solve("DE89 3704 0044 0532 0130")` returns `undefined` (one block too short)\n- `solve("XX00123456")` throws',
    referenceGlue: "export function solve(...a: any[]) { return (lib.toBBAN as any)(...a); }",
    cases: [
      {
        args: ["DE89370400440532013000"],
        returns: "37040044 0532013000",
      },
      {
        args: ["gb29 nwbk 6016 1331 9268 19", "-"],
        returns: "NWBK-601613-31926819",
      },
      {
        args: ["DE89 3704 0044 0532 0130"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["XX00123456"],
        throws: true,
      },
      {
        args: ["BE68539007547034", ""],
        returns: "539007547034",
      },
      {
        args: ["FR14 2004 1010 0505 0001 3M02 606"],
        returns: "20041 01005 0500013M026 06",
      },
      {
        args: ["it60x0542811101000000123456", " | "],
        returns: "X | 05428 | 11101 | 000000123456",
      },
      {
        args: ["ES91 2100 0418 4502 0005 1332"],
        returns: "2100 0418 4 5 0200051332",
      },
      {
        args: ["NL91ABNA0417164300", "."],
        returns: "ABNA.0417164300",
      },
      {
        args: ["NL91AB120417164300"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["DE00370400440532013000"],
        returns: "37040044 0532013000",
      },
      {
        args: ["GB29NWBK601613319268191"],
        returns: {
          $type: "undefined",
        },
      },
      {
        args: ["ZZ12 3456 7890"],
        throws: true,
      },
      {
        args: [12345],
        throws: true,
      },
      {
        args: ["DE89-3704-0044-0532-0130-00", "/"],
        returns: "37040044/0532013000",
      },
      {
        args: ["IT6010542811101000000123456"],
        returns: {
          $type: "undefined",
        },
      },
    ],
  },
  {
    id: "eu-vat-number-check",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@accountable/jsvat@1.3.4/lib/cjs/jsvat.index.cjs#checkVAT",
      name: "checkVAT",
    },
    spec: 'Write `export function solve(vat: string): { value: string | undefined; isValid: boolean; isValidFormat: boolean; isSupportedCountry: boolean; country: { name: string; isoCode: { short: string; long: string; numeric: string } } | undefined }` that checks a European VAT number for Belgium, Austria or Germany.\n\n1. Clean the input: upper-case it and delete every whitespace character, \'-\', \'.\' and \'/\'.\n2. Pick the country by the cleaned text\'s prefix: `BE` is Belgium (`{ name: "Belgium", isoCode: { short: "BE", long: "BEL", numeric: "056" } }`), `AT` is Austria (`{ name: "Austria", isoCode: { short: "AT", long: "AUT", numeric: "040" } }`), `DE` is Germany (`{ name: "Germany", isoCode: { short: "DE", long: "DEU", numeric: "276" } }`). Any other prefix (the tested inputs never start with a digit or with another country\'s code, e.g. `XX`) means no country: `isSupportedCountry` false, `country` undefined, `isValid` and `isValidFormat` false.\n3. Format (`isValidFormat`), checked on the final `value`: Belgium is `BE` then 9 digits, or 10 digits whose first is 0 or 1; Austria is `ATU` then 8 digits; Germany is `DE` then 9 digits whose first is not 0. A number from a known country in the wrong format keeps its country, with `isValid` and `isValidFormat` false.\n4. Check digits (`isValid` is true only if the format holds and the check passes), on the digits after the prefix:\n   - Belgium, 10 digits: 97 minus (the first 8 digits as a number mod 97) must equal the last 2 digits as a number. With 9 digits: try the 10-digit check with a leading `0` added, then with a leading `1` added; the first that passes makes the number valid and `value` becomes `BE` plus those 10 digits. If neither passes, it is invalid and `value` stays `BE` plus the 9 digits.\n   - Austria, 8 digits d1..d8: multiply d1..d7 by 1,2,1,2,1,2,1; a product over 9 counts as the sum of its two digits; with S the total, c = 10 - ((S + 4) mod 10), and 10 becomes 0; valid if c equals d8.\n   - Germany, 9 digits: start with p = 10; for each of the first 8 digits d: s = (d + p) mod 10, if s is 0 use 10, then p = (2 * s) mod 11. Then c = 11 - p, and 10 becomes 0; valid if c equals the 9th digit.\n5. `value` is the cleaned text (changed only by the Belgian rule above), or undefined when the cleaned text is empty. An empty result has every boolean false and `country` undefined. All five keys are always present.\n\nExamples:\n- `solve("BE 0411.905.847")` returns `{value: "BE0411905847", isValid: true, isValidFormat: true, isSupportedCountry: true, country: {name: "Belgium", isoCode: {short: "BE", long: "BEL", numeric: "056"}}}`\n- `solve("be411905847")` returns `{value: "BE0411905847", isValid: true, isValidFormat: true, isSupportedCountry: true, country: {name: "Belgium", isoCode: {short: "BE", long: "BEL", numeric: "056"}}}`\n- `solve("ATU12011205")` returns `{value: "ATU12011205", isValid: false, isValidFormat: true, isSupportedCountry: true, country: {name: "Austria", isoCode: {short: "AT", long: "AUT", numeric: "040"}}}`\n- `solve("XX123456")` returns `{value: "XX123456", isValid: false, isValidFormat: false, isSupportedCountry: false, country: undefined}`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.checkVAT as any)(...a); }",
    cases: [
      {
        args: ["BE 0411.905.847"],
        returns: {
          value: "BE0411905847",
          isValid: true,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["be411905847"],
        returns: {
          value: "BE0411905847",
          isValid: true,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["ATU12011205"],
        returns: {
          value: "ATU12011205",
          isValid: false,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Austria",
            isoCode: {
              short: "AT",
              long: "AUT",
              numeric: "040",
            },
          },
        },
      },
      {
        args: ["XX123456"],
        returns: {
          value: "XX123456",
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: false,
          country: {
            $type: "undefined",
          },
        },
      },
      {
        args: [""],
        returns: {
          value: {
            $type: "undefined",
          },
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: false,
          country: {
            $type: "undefined",
          },
        },
      },
      {
        args: ["DE136695976"],
        returns: {
          value: "DE136695976",
          isValid: true,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Germany",
            isoCode: {
              short: "DE",
              long: "DEU",
              numeric: "276",
            },
          },
        },
      },
      {
        args: ["DE136695977"],
        returns: {
          value: "DE136695977",
          isValid: false,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Germany",
            isoCode: {
              short: "DE",
              long: "DEU",
              numeric: "276",
            },
          },
        },
      },
      {
        args: ["DE036695976"],
        returns: {
          value: "DE036695976",
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: true,
          country: {
            name: "Germany",
            isoCode: {
              short: "DE",
              long: "DEU",
              numeric: "276",
            },
          },
        },
      },
      {
        args: ["AT12011204"],
        returns: {
          value: "AT12011204",
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: true,
          country: {
            name: "Austria",
            isoCode: {
              short: "AT",
              long: "AUT",
              numeric: "040",
            },
          },
        },
      },
      {
        args: ["atu-1201-1204"],
        returns: {
          value: "ATU12011204",
          isValid: true,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Austria",
            isoCode: {
              short: "AT",
              long: "AUT",
              numeric: "040",
            },
          },
        },
      },
      {
        args: ["BE0897221791"],
        returns: {
          value: "BE0897221791",
          isValid: false,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["BE100000091"],
        returns: {
          value: "BE1100000091",
          isValid: true,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["BE123"],
        returns: {
          value: "BE123",
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["   "],
        returns: {
          value: {
            $type: "undefined",
          },
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: false,
          country: {
            $type: "undefined",
          },
        },
      },
      {
        args: ["BE411905848"],
        returns: {
          value: "BE411905848",
          isValid: false,
          isValidFormat: true,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
      {
        args: ["BE2411905847"],
        returns: {
          value: "BE2411905847",
          isValid: false,
          isValidFormat: false,
          isSupportedCountry: true,
          country: {
            name: "Belgium",
            isoCode: {
              short: "BE",
              long: "BEL",
              numeric: "056",
            },
          },
        },
      },
    ],
  },
  {
    id: "format-money-turkish-notation",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@handijitcom/tr@1.3.0/build/index.cjs#formatMoney",
      name: "formatMoney",
    },
    spec: 'Write `export function solve(minor: number | bigint, options?: { currency?: "TRY" | "USD" | "EUR" | "GBP"; fraction?: boolean | "auto"; sign?: "negative" | "always"; symbol?: boolean }): string` that formats an amount given in minor units (1/100 of the unit: kuruş or cents) in Turkish notation.\n\nRules:\n- The whole part is grouped in threes with `.` (`1.234.567`); the minor part follows a `,` as exactly two digits (`1.250,50`, `0,05`).\n- `currency` (default `"TRY"`) picks the symbol written in front of the digits: `₺`, `$`, `€`, `£`. `symbol: false` leaves the symbol out.\n- `fraction` (default `true`): `true` always shows the two minor digits; `false` rounds to the whole unit, halves away from zero (150 → 2, -150 → -2), and shows no comma; `"auto"` shows the two minor digits only when the amount is not a whole number of units, otherwise behaves like `false`.\n- The sign comes first, before the symbol. A negative amount takes the typographic minus `−` (U+2212), not `-`. With `sign: "always"` a positive amount takes `+`; zero never takes a sign. The sign is decided after rounding, so an amount that rounds to zero has no sign (`-49` with `fraction: false` is `"₺0"`).\n- `minor` may be a `bigint` for amounts beyond the safe integer range.\n- Throw (a `RangeError`) when `minor` is a number that is not a safe integer (such as `1.5`), or when `currency`, `fraction` or `sign` has any value other than those listed.\n\nExamples:\n- `solve(125050, { fraction: false })` returns `"₺1.251"`\n- `solve(-125000, { currency: "USD" })` returns `"\\u2212$1.250,00"` (starts with U+2212)\n- `solve(14990, { fraction: "auto", sign: "always" })` returns `"+₺149,90"`\n- `solve(125000, { currency: "EUR", fraction: "auto", symbol: false })` returns `"1.250"`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.formatMoney as any)(...a); }",
    cases: [
      {
        args: [
          125050,
          {
            fraction: false,
          },
        ],
        returns: "₺1.251",
      },
      {
        args: [
          -125000,
          {
            currency: "USD",
          },
        ],
        returns: "−$1.250,00",
      },
      {
        args: [
          14990,
          {
            fraction: "auto",
            sign: "always",
          },
        ],
        returns: "+₺149,90",
      },
      {
        args: [
          125000,
          {
            currency: "EUR",
            fraction: "auto",
            symbol: false,
          },
        ],
        returns: "1.250",
      },
      {
        args: [125050],
        returns: "₺1.250,50",
      },
      {
        args: [5],
        returns: "₺0,05",
      },
      {
        args: [
          -49,
          {
            fraction: false,
          },
        ],
        returns: "₺0",
      },
      {
        args: [
          -150,
          {
            fraction: false,
            currency: "GBP",
          },
        ],
        returns: "−£2",
      },
      {
        args: [
          0,
          {
            sign: "always",
          },
        ],
        returns: "₺0,00",
      },
      {
        args: [
          123456789012,
          {
            currency: "GBP",
          },
        ],
        returns: "£1.234.567.890,12",
      },
      {
        args: [
          -250,
          {
            sign: "always",
            fraction: "auto",
          },
        ],
        returns: "−₺2,50",
      },
      {
        args: [
          99999950,
          {
            fraction: false,
            symbol: false,
          },
        ],
        returns: "1.000.000",
      },
      {
        args: [
          {
            $bigint: "123456789012345678",
          },
          {
            currency: "USD",
          },
        ],
        returns: "$1.234.567.890.123.456,78",
      },
      {
        args: [1.5],
        throws: true,
      },
      {
        args: [
          100,
          {
            currency: "JPY",
          },
        ],
        throws: true,
      },
      {
        args: [
          100,
          {
            fraction: "yes",
          },
        ],
        throws: true,
      },
    ],
  },
  {
    id: "mask-turkish-phone-while-typing",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@handijitcom/tr@1.3.0/build/index.cjs#formatPhoneInput",
      name: "formatPhoneInput",
    },
    spec: 'Write `export function solve(value: unknown): string` that formats what a user has typed so far into a Turkish phone field, as the live mask of that field (partial numbers included).\n\nRules:\n- If `value` is not a string, return `""`.\n- Ignore leading whitespace.\n- If the text then starts with `+`: if its digits (every other character ignored) start with `90`, return `"+90"`, a space, and the grouped national part (below) of the digits after that `90`, with no trailing space (so `"+90"` alone gives `"+90"`). Otherwise it is a foreign number: return `+` followed by the rest of the text with every character that is neither a digit nor whitespace removed and each run of whitespace replaced by one space (nothing else is trimmed or regrouped).\n- Otherwise only the digits count, every other character ignored:\n  - if the first digit is `0`, return `"0"` immediately followed by the grouped national part of the remaining digits;\n  - else if the digits start with `90` and there are more than 10 digits, return `"+90 "` followed by the grouped national part of the digits after `90`;\n  - else return the grouped national part of all the digits.\n- Grouping a national part: if it starts with `444` and has at most 7 digits, split it into groups of 3, 2, 2; otherwise keep only its first 10 digits (extra digits are dropped) and split them into groups of 3, 3, 2, 2. Groups are filled as far as the digits go (the last one may be short) and joined by single spaces; no digits give `""`.\n\nExamples:\n- `solve("05321")` returns `"0532 1"`\n- `solve("+90 (532) 123-4567")` returns `"+90 532 123 45 67"`\n- `solve("4441234")` returns `"444 12 34"`\n- `solve("+44 (20) 7946-0958")` returns `"+44 20 79460958"`',
    referenceGlue:
      "export function solve(...a: any[]) { return (lib.formatPhoneInput as any)(...a); }",
    cases: [
      {
        args: ["05321"],
        returns: "0532 1",
      },
      {
        args: ["+90 (532) 123-4567"],
        returns: "+90 532 123 45 67",
      },
      {
        args: ["4441234"],
        returns: "444 12 34",
      },
      {
        args: ["+44 (20) 7946-0958"],
        returns: "+44 20 79460958",
      },
      {
        args: ["05321234567"],
        returns: "0532 123 45 67",
      },
      {
        args: ["5321234567"],
        returns: "532 123 45 67",
      },
      {
        args: ["905321234567"],
        returns: "+90 532 123 45 67",
      },
      {
        args: ["0532 123 45 67 89"],
        returns: "0532 123 45 67",
      },
      {
        args: ["+90"],
        returns: "+90",
      },
      {
        args: ["  +1   212  555"],
        returns: "+1 212 555",
      },
      {
        args: [null],
        returns: "",
      },
      {
        args: ["0444 12 34"],
        returns: "0444 12 34",
      },
      {
        args: ["53212"],
        returns: "532 12",
      },
      {
        args: ["9053212345"],
        returns: "905 321 23 45",
      },
      {
        args: ["44412345"],
        returns: "444 123 45",
      },
      {
        args: ["0532abc123"],
        returns: "0532 123",
      },
    ],
  },
  {
    id: "normalize-mobile-number-e164",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "phone@3.1.75/dist/index.js#phone",
      name: "phone",
    },
    spec: 'Write `export function solve(input: string, options?: { country?: string }): { isValid: boolean; phoneNumber: string | null; countryIso2: string | null; countryIso3: string | null; countryCode: string | null }` that checks a typed-in mobile phone number and normalizes it to E.164 form (`+` followed by the calling code and the national number, digits only).\n\nOnly these countries are supported (ISO alpha-2 / alpha-3, calling code, allowed national-number lengths, allowed leading digits of a mobile national number):\n- GB / GBR, 44, length 10, starts with 7\n- HK / HKG, 852, length 8, starts with 4, 5, 6, 70, 71, 72, 73, 81, 82, 83, 84, 85, 86, 87, 88, 89 or 9\n- IN / IND, 91, length 10, starts with 6, 7, 8 or 9\n- AU / AUS, 61, length 9, starts with 4\n- DE / DEU, 49, length 10 or 11, starts with 15, 16 or 17\n- FR / FRA, 33, length 9, starts with 6 or 7\n- SG / SGP, 65, length 8, starts with 8 or 9\n- JP / JPN, 81, length 10, starts with 70, 80 or 90\n\nRules:\n- Trim the input. It "has a plus" if the trimmed text starts with `+`. Then drop every non-digit character.\n- With `options.country` (alpha-2 or alpha-3, case-insensitive): a code not in the table gives the invalid result. Otherwise remove all leading zeros from the digits; if there is no plus and the digit count equals one of that country\'s national lengths, put the calling code in front. The digits must then start with that country\'s calling code (a number with a plus but another country\'s code is invalid), and what follows the code must have an allowed length and leading digits. So a number given without a plus but already including the calling code is also accepted.\n- Without a country, the input always has a plus: find the country whose calling code the digits start with and whose rules the rest meets. If none does, drop one single extra digit right after the calling code (a domestic trunk digit such as `0`) and check again.\n- A valid number gives `{ isValid: true, phoneNumber, countryIso2, countryIso3, countryCode }`, where `countryCode` is the calling code with a `+`. Anything else gives `{ isValid: false, phoneNumber: null, countryIso2: null, countryIso3: null, countryCode: null }`.\n\nExamples:\n- `solve("+852 6569-8900")` returns `{ isValid: true, phoneNumber: "+85265698900", countryIso2: "HK", countryIso3: "HKG", countryCode: "+852" }`\n- `solve("07911 123456", { country: "GB" })` returns `{ isValid: true, phoneNumber: "+447911123456", countryIso2: "GB", countryIso3: "GBR", countryCode: "+44" }`\n- `solve("+44 07911 123456")` returns `{ isValid: true, phoneNumber: "+447911123456", countryIso2: "GB", countryIso3: "GBR", countryCode: "+44" }`\n- `solve("+852 2356-4902")` returns `{ isValid: false, phoneNumber: null, countryIso2: null, countryIso3: null, countryCode: null }`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.phone as any)(...a); }",
    cases: [
      {
        args: ["+852 6569-8900"],
        returns: {
          isValid: true,
          phoneNumber: "+85265698900",
          countryIso2: "HK",
          countryIso3: "HKG",
          countryCode: "+852",
        },
      },
      {
        args: [
          "07911 123456",
          {
            country: "GB",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+447911123456",
          countryIso2: "GB",
          countryIso3: "GBR",
          countryCode: "+44",
        },
      },
      {
        args: ["+44 07911 123456"],
        returns: {
          isValid: true,
          phoneNumber: "+447911123456",
          countryIso2: "GB",
          countryIso3: "GBR",
          countryCode: "+44",
        },
      },
      {
        args: ["+852 2356-4902"],
        returns: {
          isValid: false,
          phoneNumber: null,
          countryIso2: null,
          countryIso3: null,
          countryCode: null,
        },
      },
      {
        args: [
          "91234567",
          {
            country: "hkg",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+85291234567",
          countryIso2: "HK",
          countryIso3: "HKG",
          countryCode: "+852",
        },
      },
      {
        args: [
          "+44 7911 123456",
          {
            country: "HK",
          },
        ],
        returns: {
          isValid: false,
          phoneNumber: null,
          countryIso2: null,
          countryIso3: null,
          countryCode: null,
        },
      },
      {
        args: ["+49 1512 3456789"],
        returns: {
          isValid: true,
          phoneNumber: "+4915123456789",
          countryIso2: "DE",
          countryIso3: "DEU",
          countryCode: "+49",
        },
      },
      {
        args: [
          "0151 23456789",
          {
            country: "DEU",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+4915123456789",
          countryIso2: "DE",
          countryIso3: "DEU",
          countryCode: "+49",
        },
      },
      {
        args: ["+61 412 345 678"],
        returns: {
          isValid: true,
          phoneNumber: "+61412345678",
          countryIso2: "AU",
          countryIso3: "AUS",
          countryCode: "+61",
        },
      },
      {
        args: [
          "98765 43210",
          {
            country: "IN",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+919876543210",
          countryIso2: "IN",
          countryIso3: "IND",
          countryCode: "+91",
        },
      },
      {
        args: [
          "919876543210",
          {
            country: "IND",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+919876543210",
          countryIso2: "IN",
          countryIso3: "IND",
          countryCode: "+91",
        },
      },
      {
        args: ["+33 6 12 34 56 78"],
        returns: {
          isValid: true,
          phoneNumber: "+33612345678",
          countryIso2: "FR",
          countryIso3: "FRA",
          countryCode: "+33",
        },
      },
      {
        args: ["+65 6123 4567"],
        returns: {
          isValid: false,
          phoneNumber: null,
          countryIso2: null,
          countryIso3: null,
          countryCode: null,
        },
      },
      {
        args: [
          "090-1234-5678",
          {
            country: "JP",
          },
        ],
        returns: {
          isValid: true,
          phoneNumber: "+819012345678",
          countryIso2: "JP",
          countryIso3: "JPN",
          countryCode: "+81",
        },
      },
      {
        args: [
          "7911 12345",
          {
            country: "GB",
          },
        ],
        returns: {
          isValid: false,
          phoneNumber: null,
          countryIso2: null,
          countryIso3: null,
          countryCode: null,
        },
      },
      {
        args: [
          "+852 6569-8900",
          {
            country: "XX",
          },
        ],
        returns: {
          isValid: false,
          phoneNumber: null,
          countryIso2: null,
          countryIso3: null,
          countryCode: null,
        },
      },
    ],
  },
  {
    id: "nanp-phone-number-validity",
    class: "fit",
    shape: "direct",
    size: "medium",
    hand: true,
    lib: {
      id: "@reallyuseful/phonenumber@2.0.0/build/src/valid.js#valid",
      name: "valid",
    },
    spec: 'Write `export function solve(phoneNumber: string): boolean` that says whether a US/Canadian (North American Numbering Plan) phone number follows the digit rules of a potentially valid number. Formatting does not matter: first remove every character that is not a digit 0-9 (spaces, punctuation, `+`, letters, anything else) and work only on the remaining digits.\n\nThe digits must be exactly 10 digits, or exactly 11 digits whose first digit is `1` (that leading `1` is then dropped). Of the 10 digits, the first three are the area code (NPA), the next three the prefix (NXX), and the last four the station. The NPA and the NXX must each start with a digit 2-9. Anything else (short numbers like `911`, 7-digit local numbers, too many digits, a leading digit other than `1`) returns `false`.\n\nThen return `false` if any of these holds, otherwise `true`:\n- the NPA ends in `11`;\n- the NPA ends in `00` and is not `800`;\n- the NXX ends in `11`, unless the NPA is one of the toll-free area codes `800`, `888`, `877`, `866`, `855`, `844`, `833`;\n- the NXX is `555` and the station is neither `1212` nor `4334`.\n\nExamples:\n- `solve("206.867.1234")` returns `true`\n- `solve("1-206-555-6666")` returns `false`\n- `solve("(800) 211-3333")` returns `true`\n- `solve("206-123-4567")` returns `false`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.valid as any)(...a); }",
    cases: [
      {
        args: ["206.867.1234"],
        returns: true,
      },
      {
        args: ["1-206-555-6666"],
        returns: false,
      },
      {
        args: ["(800) 211-3333"],
        returns: true,
      },
      {
        args: ["206-123-4567"],
        returns: false,
      },
      {
        args: ["911"],
        returns: false,
      },
      {
        args: ["867-1234"],
        returns: false,
      },
      {
        args: ["+1 (411) 867-1234"],
        returns: false,
      },
      {
        args: ["600 867 1234"],
        returns: false,
      },
      {
        args: ["800-867-1234"],
        returns: true,
      },
      {
        args: ["206 411 1234"],
        returns: false,
      },
      {
        args: ["206-555-1212"],
        returns: true,
      },
      {
        args: ["2065554334"],
        returns: true,
      },
      {
        args: ["12068671234"],
        returns: true,
      },
      {
        args: ["2-206-867-1234"],
        returns: false,
      },
      {
        args: ["206-867-12345"],
        returns: false,
      },
      {
        args: ["call me at 206 867 1234!"],
        returns: true,
      },
    ],
  },
  {
    id: "escape-text-for-html",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "ip-address@10.7.7/dist/v6/helpers.js#escapeHtml",
      name: "escapeHtml",
    },
    spec: 'Write `export function solve(s: string): string` that escapes a string of text so it can be placed safely inside HTML content or a quoted attribute value. Replace every `&` with `&amp;`, every `<` with `&lt;`, every `>` with `&gt;`, every double quote `"` with `&quot;`, and every single quote `\'` with `&#39;`. Every other character, including newlines, tabs and non-ASCII letters, is kept unchanged. The input is treated as plain text: an `&` that already begins an entity such as `&amp;` is escaped again, not left alone.\n\nExamples:\n- `solve("<a href=\\"x\\">Tom & Jerry</a>")` returns `"&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&lt;/a&gt;"`\n- `solve("it\'s")` returns `"it&#39;s"`\n- `solve("&amp;")` returns `"&amp;amp;"`\n- `solve("plain text")` returns `"plain text"`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.escapeHtml as any)(...a); }",
    cases: [
      {
        args: ['<a href="x">Tom & Jerry</a>'],
        returns: "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&lt;/a&gt;",
      },
      {
        args: ["it's"],
        returns: "it&#39;s",
      },
      {
        args: ["&amp;"],
        returns: "&amp;amp;",
      },
      {
        args: ["plain text"],
        returns: "plain text",
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["5 > 3 && 2 < 4"],
        returns: "5 &gt; 3 &amp;&amp; 2 &lt; 4",
      },
      {
        args: ['"quoted"'],
        returns: "&quot;quoted&quot;",
      },
      {
        args: ["''"],
        returns: "&#39;&#39;",
      },
      {
        args: ["<<>>"],
        returns: "&lt;&lt;&gt;&gt;",
      },
      {
        args: ["&lt;b&gt;"],
        returns: "&amp;lt;b&amp;gt;",
      },
      {
        args: ["2001:db8::1"],
        returns: "2001:db8::1",
      },
      {
        args: ["café — ok"],
        returns: "café — ok",
      },
      {
        args: ["a\n<b>\tc"],
        returns: "a\n&lt;b&gt;\tc",
      },
    ],
  },
  {
    id: "utc-date-fields-to-epoch-ms",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "cron-schedule@8.0.1/dist/utils.js#getUtcTime",
      name: "getUtcTime",
    },
    spec: "Write `export function solve(t: { year: number; month: number; day: number; hour: number; minute: number; second: number }): number` that converts a calendar date and time, read as UTC, into the number of milliseconds since 1970-01-01T00:00:00Z (negative before then). The month is 0-based (0 = January, 11 = December). The year is always taken literally on the proleptic Gregorian calendar: years 0 to 99 mean those years (50 is the year 50, not 1950), year 0 exists and negative years count back from it. Every field is an integer but may be out of range or negative, and rolls over into the larger units exactly as JavaScript's Date does (month 12 is January of the next year, day 0 is the last day of the previous month, hour 24 is midnight of the next day, minute 90 is one hour thirty, second -30 is thirty seconds earlier). There are no milliseconds in the input.\n\nExamples:\n- `solve({ year: 2024, month: 0, day: 15, hour: 10, minute: 30, second: 0 })` returns `1705314600000`\n- `solve({ year: 50, month: 5, day: 1, hour: 0, minute: 0, second: 0 })` returns `-60576249600000`\n- `solve({ year: 2023, month: 12, day: 1, hour: 0, minute: 0, second: 0 })` returns `1704067200000`\n- `solve({ year: 1969, month: 11, day: 31, hour: 23, minute: 59, second: 59 })` returns `-1000`",
    referenceGlue: "export function solve(...a: any[]) { return (lib.getUtcTime as any)(...a); }",
    cases: [
      {
        args: [
          {
            year: 2024,
            month: 0,
            day: 15,
            hour: 10,
            minute: 30,
            second: 0,
          },
        ],
        returns: 1705314600000,
      },
      {
        args: [
          {
            year: 50,
            month: 5,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: -60576249600000,
      },
      {
        args: [
          {
            year: 2023,
            month: 12,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: 1704067200000,
      },
      {
        args: [
          {
            year: 1969,
            month: 11,
            day: 31,
            hour: 23,
            minute: 59,
            second: 59,
          },
        ],
        returns: -1000,
      },
      {
        args: [
          {
            year: 1970,
            month: 0,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: 0,
      },
      {
        args: [
          {
            year: 0,
            month: 0,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: -62167219200000,
      },
      {
        args: [
          {
            year: 99,
            month: 11,
            day: 31,
            hour: 23,
            minute: 59,
            second: 59,
          },
        ],
        returns: -59011459201000,
      },
      {
        args: [
          {
            year: 99,
            month: 12,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: -59011459200000,
      },
      {
        args: [
          {
            year: 2024,
            month: 2,
            day: 0,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: 1709164800000,
      },
      {
        args: [
          {
            year: 2023,
            month: 1,
            day: 29,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: 1677628800000,
      },
      {
        args: [
          {
            year: 2000,
            month: 0,
            day: 1,
            hour: 24,
            minute: 0,
            second: 0,
          },
        ],
        returns: 946771200000,
      },
      {
        args: [
          {
            year: -1,
            month: 0,
            day: 1,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: -62198755200000,
      },
      {
        args: [
          {
            year: 1900,
            month: 1,
            day: 29,
            hour: 0,
            minute: 0,
            second: 0,
          },
        ],
        returns: -2203891200000,
      },
      {
        args: [
          {
            year: 12,
            month: 1,
            day: 29,
            hour: 12,
            minute: 0,
            second: 0,
          },
        ],
        returns: -61783387200000,
      },
      {
        args: [
          {
            year: 2021,
            month: 5,
            day: 15,
            hour: 0,
            minute: 90,
            second: -30,
          },
        ],
        returns: 1623720570000,
      },
    ],
  },
  {
    id: "count-words-latin-and-cjk",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "@hiseven/demo@0.1.2/lib/index.js#wordCount",
      name: "wordCount",
    },
    spec: 'Write `export function solve(text: string): number` that counts the words in a text that mixes English and Chinese.\n\nA Latin word is a maximal run of ASCII letters and digits (`A`-`Z`, `a`-`z`, `0`-`9`); a single apostrophe (`\'`) or hyphen (`-`) that has an ASCII letter or digit directly on both sides joins the runs around it into one word (so `don\'t` and `stop-me` are one word each). Each CJK ideograph in the range U+4E00 to U+9FFF counts as one word by itself. Every other character (spaces, punctuation including `_` and `.`, full-width punctuation, kana, accented or other non-ASCII letters) only separates words and is never counted. An apostrophe or hyphen that is doubled, leading or trailing does not join anything. Return the number of Latin words plus the number of CJK ideographs; an empty text gives 0.\n\nExamples:\n- `solve("hello world")` returns `2`\n- `solve("你好 world")` returns `3`\n- `solve("don\'t stop-me now")` returns `3`\n- `solve("a--b \'x\' c-")` returns `4`',
    referenceGlue: "export function solve(...a: any[]) { return (lib.wordCount as any)(...a); }",
    cases: [
      {
        args: ["hello world"],
        returns: 2,
      },
      {
        args: ["你好 world"],
        returns: 3,
      },
      {
        args: ["don't stop-me now"],
        returns: 3,
      },
      {
        args: ["a--b 'x' c-"],
        returns: 4,
      },
      {
        args: [""],
        returns: 0,
      },
      {
        args: ["   \n\t"],
        returns: 0,
      },
      {
        args: ["123 abc4"],
        returns: 2,
      },
      {
        args: ["hello,world!"],
        returns: 2,
      },
      {
        args: ["中文，测试"],
        returns: 4,
      },
      {
        args: ["rock'n'roll"],
        returns: 1,
      },
      {
        args: ["x-y-z_w"],
        returns: 2,
      },
      {
        args: ["日本ひらがな"],
        returns: 2,
      },
      {
        args: ["v2.0 is out"],
        returns: 4,
      },
      {
        args: ["A1-B2'C3 end'"],
        returns: 2,
      },
    ],
  },
  {
    id: "append-empty-ini-section",
    class: "fit",
    shape: "direct",
    size: "small",
    hand: true,
    lib: {
      id: "js-ini-parser@1.6.1/dist/index.cjs#addSection",
      name: "addSection",
    },
    spec: 'Write `export function solve(sections: { section: string; blocks: any[] }[], name: string): { section: string; blocks: any[] }` that adds a new, empty section to a parsed INI document. The document is an array of section records, each `{ section: <name>, blocks: [...] }`. Append `{ section: name, blocks: [] }` to the end of `sections` (mutating the array in place) and return a section record `{ section: name, blocks: [] }`. The name is used exactly as given (no trimming, case change or bracket stripping; an empty string is allowed). There is no duplicate check: if a section with that name already exists, a second one is appended anyway, and the returned record is still empty. If `sections` is not an array (for example `null` or a plain object), throw.\n\nExamples:\n- `solve([], "server")` returns `{ section: "server", blocks: [] }`\n- `solve([{ section: "server", blocks: [{ type: "data", key: "port", value: "8080" }] }], "database")` returns `{ section: "database", blocks: [] }`\n- `solve([{ section: "server", blocks: [] }], "server")` returns `{ section: "server", blocks: [] }`\n- `solve(null, "server")` throws',
    referenceGlue: "export function solve(...a: any[]) { return (lib.addSection as any)(...a); }",
    cases: [
      {
        args: [[], "server"],
        returns: {
          section: "server",
          blocks: [],
        },
      },
      {
        args: [
          [
            {
              section: "server",
              blocks: [
                {
                  type: "data",
                  key: "port",
                  value: "8080",
                },
              ],
            },
          ],
          "database",
        ],
        returns: {
          section: "database",
          blocks: [],
        },
      },
      {
        args: [
          [
            {
              section: "server",
              blocks: [],
            },
          ],
          "server",
        ],
        returns: {
          section: "server",
          blocks: [],
        },
      },
      {
        args: [null, "server"],
        throws: true,
      },
      {
        args: [[], ""],
        returns: {
          section: "",
          blocks: [],
        },
      },
      {
        args: [
          [
            {
              section: "a",
              blocks: [
                {
                  type: "comment",
                  text: ";hi",
                },
              ],
            },
            {
              section: "b",
              blocks: [],
            },
          ],
          "c",
        ],
        returns: {
          section: "c",
          blocks: [],
        },
      },
      {
        args: [[], "my section"],
        returns: {
          section: "my section",
          blocks: [],
        },
      },
      {
        args: [[], "owner.name"],
        returns: {
          section: "owner.name",
          blocks: [],
        },
      },
      {
        args: [{}, "x"],
        throws: true,
      },
      {
        args: [
          [
            {
              section: "",
              blocks: [],
            },
          ],
          "global",
        ],
        returns: {
          section: "global",
          blocks: [],
        },
      },
      {
        args: [[], "[weird]"],
        returns: {
          section: "[weird]",
          blocks: [],
        },
      },
      {
        args: [
          [
            {
              section: "db",
              blocks: [
                {
                  type: "data",
                  key: "host",
                  value: "localhost",
                  comment: {
                    type: "comment",
                    text: ";main",
                  },
                },
              ],
            },
          ],
          "DB",
        ],
        returns: {
          section: "DB",
          blocks: [],
        },
      },
    ],
  },
  {
    id: "verified-iban-to-national-account-blocks",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "iban-ts@1.0.1/src/index.ts#toBBAN",
        differs:
          'For "DE89370400440532013001" (correct structure, wrong check digits) it returns "37040044 0532013001" instead of null; it also returns a block string for other countries such as "FR1420041010050500013M02606" ("20041 01005 0500013M026 06") instead of null, returns undefined rather than null for a bad structure, and throws on "".',
      },
    ],
    spec: 'Write `export function solve(iban: string): string | null` that takes an IBAN typed by a user and returns its national account number (the part after the country code and the two check digits), split into its national blocks joined by a single space, or `null` if the IBAN is not valid.\n\nFirst ignore every character that is not an ASCII letter or digit, and treat letters case-insensitively (upper-case them). Then only these four countries are supported, with these blocks after the first four characters (digit = 0-9, letter = A-Z):\n- DE: 8 digits, 10 digits\n- GB: 4 letters, 6 digits, 8 digits\n- NL: 4 letters, 10 digits\n- BE: 3 digits, 7 digits, 2 digits\n\nReturn `null` if the country code is not one of these four, if characters 3 and 4 are not both digits, if the rest does not match the country\'s blocks exactly (same total length), or if the ISO 7064 MOD 97-10 check fails: move the first four characters to the end, replace each letter by two digits (A=10 ... Z=35), and the resulting number modulo 97 must be 1. Never throw for string input.\n\nExamples:\n- `solve("DE89370400440532013000")` returns `"37040044 0532013000"`\n- `solve("DE89370400440532013001")` returns `null`\n- `solve("gb29 nwbk 6016 1331 9268 19")` returns `"NWBK 601613 31926819"`\n- `solve("FR1420041010050500013M02606")` returns `null`',
    cases: [
      {
        args: ["DE89370400440532013000"],
        returns: "37040044 0532013000",
      },
      {
        args: ["DE89370400440532013001"],
        returns: null,
      },
      {
        args: ["gb29 nwbk 6016 1331 9268 19"],
        returns: "NWBK 601613 31926819",
      },
      {
        args: ["FR1420041010050500013M02606"],
        returns: null,
      },
      {
        args: ["BE68539007547034"],
        returns: "539 0075470 34",
      },
      {
        args: ["BE68-5390-0754-7034"],
        returns: "539 0075470 34",
      },
      {
        args: ["NL91ABNA0417164300"],
        returns: "ABNA 0417164300",
      },
      {
        args: ["NL91 ABNA 0417 1643 00 1"],
        returns: null,
      },
      {
        args: ["GB29NWBK60161331926818"],
        returns: null,
      },
      {
        args: ["GB29N1BK60161331926819"],
        returns: null,
      },
      {
        args: [""],
        returns: null,
      },
      {
        args: ["NL91ABNA0417164301"],
        returns: null,
      },
      {
        args: ["de89 3704 0044 0532 0130 00"],
        returns: "37040044 0532013000",
      },
      {
        args: ["DE8937040044053201300"],
        returns: null,
      },
      {
        args: ["GB82WEST12345698765432"],
        returns: "WEST 123456 98765432",
      },
      {
        args: ["BE71096123456769"],
        returns: "096 1234567 69",
      },
    ],
    referenceScratch:
      'export function solve(iban: string): string | null {\n  const s = iban.replace(/[^A-Za-z0-9]/g, "").toUpperCase();\n  const specs: Record<string, Array<[string, number]>> = {\n    DE: [["0-9", 8], ["0-9", 10]],\n    GB: [["A-Z", 4], ["0-9", 6], ["0-9", 8]],\n    NL: [["A-Z", 4], ["0-9", 10]],\n    BE: [["0-9", 3], ["0-9", 7], ["0-9", 2]],\n  };\n  const spec = Object.prototype.hasOwnProperty.call(specs, s.slice(0, 2)) ? specs[s.slice(0, 2)] : undefined;\n  if (!spec || !/^[0-9]{2}$/.test(s.slice(2, 4))) return null;\n  const re = new RegExp("^" + spec.map(([c, n]) => `([${c}]{${n}})`).join("") + "$");\n  const m = re.exec(s.slice(4));\n  if (!m) return null;\n  let r = 0;\n  for (const ch of s.slice(4) + s.slice(0, 4)) {\n    const v = ch >= "A" ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48;\n    r = (v >= 10 ? r * 100 + v : r * 10 + v) % 97;\n  }\n  return r === 1 ? m.slice(1).join(" ") : null;\n}',
  },
  {
    id: "normalize-belgian-vat-number",
    class: "none",
    shape: "direct",
    size: "small",
    hand: true,
    near: [
      {
        id: "@accountable/jsvat@1.3.4/lib/cjs/jsvat.index.cjs#checkVAT",
        differs:
          'solve("0411.905.847"), a Belgian number written without the BE prefix: the module does not return "BE0411905847" but a result object { value: "0411905847", isValid: false, isValidFormat: false, isSupportedCountry: true, country: Brazil }, since it needs the country prefix and reads a bare number as Brazilian; it also never returns a string or null, only that object',
      },
    ],
    spec: 'Write `export function solve(input: string): string | null` that checks a Belgian VAT (enterprise) number and returns it in canonical form, or `null` if it is not valid.\n\nRules, in order:\n1. Remove every space, dot (`.`) and hyphen (`-`). Letters are case-insensitive.\n2. If what remains starts with `BE`, drop that prefix; the prefix is optional.\n3. If exactly 9 digits remain (the old format), put a `0` in front of them.\n4. What remains must now be exactly 10 digits whose first digit is `0` or `1`; anything else (another length, another first digit, any other character such as a letter or `/`) gives `null`.\n5. The number is valid when 97 minus (the first 8 digits, read as a number, modulo 97) equals the last 2 digits read as a number.\n6. If valid, return `"BE"` followed by the 10 digits; otherwise return `null`.\n\nExamples:\n- `solve("BE0411905847")` returns `"BE0411905847"`\n- `solve("0411.905.847")` returns `"BE0411905847"`\n- `solve("be 411 905 847")` returns `"BE0411905847"`\n- `solve("BE0411905848")` returns `null`',
    cases: [
      {
        args: ["BE0411905847"],
        returns: "BE0411905847",
      },
      {
        args: ["0411.905.847"],
        returns: "BE0411905847",
      },
      {
        args: ["be 411 905 847"],
        returns: "BE0411905847",
      },
      {
        args: ["BE0411905848"],
        returns: null,
      },
      {
        args: ["BE 0897.221.791"],
        returns: null,
      },
      {
        args: ["BE1000000021"],
        returns: "BE1000000021",
      },
      {
        args: ["1000.000.21"],
        returns: null,
      },
      {
        args: ["BE2411905847"],
        returns: null,
      },
      {
        args: ["NL0411905847"],
        returns: null,
      },
      {
        args: [""],
        returns: null,
      },
      {
        args: ["BE04119058470"],
        returns: null,
      },
      {
        args: ["0411/905/847"],
        returns: null,
      },
      {
        args: ["BE-0411-905-847"],
        returns: "BE0411905847",
      },
      {
        args: ["BE041190584A"],
        returns: null,
      },
      {
        args: ["41190584"],
        returns: null,
      },
    ],
    referenceScratch:
      'export function solve(input: string): string | null {\n  let s = input.replace(/[\\s.\\-]/g, "").toUpperCase();\n  if (s.startsWith("BE")) s = s.slice(2);\n  if (/^\\d{9}$/.test(s)) s = "0" + s;\n  if (!/^[01]\\d{9}$/.test(s)) return null;\n  const check = 97 - (Number(s.slice(0, 8)) % 97);\n  return check === Number(s.slice(8, 10)) ? "BE" + s : null;\n}',
  },
  {
    id: "format-kurus-as-tl-suffix",
    class: "none",
    shape: "direct",
    size: "small",
    hand: true,
    near: [
      {
        id: "@handijitcom/tr@1.3.0/build/index.cjs#formatMoney",
        differs:
          'for 125050 it returns "₺1.250,50" (the ₺ sign in front, no " TL" after), and for -125000 it returns "−₺1.250,00" with the typographic minus U+2212 instead of "-1.250,00 TL"',
      },
    ],
    spec: 'Write `export function solve(kurus: number): string` that formats an amount of Turkish lira given as a whole number of kuruş (100 kuruş = 1 lira; the input is always a safe integer, possibly negative or zero) the way it is written on a Turkish invoice: the lira part with a dot `.` between every group of three digits counted from the right, then a comma `,`, then exactly two kuruş digits, then a space and `TL`. A negative amount starts with an ASCII hyphen-minus `-` before the digits; zero and positive amounts have no sign.\n\nExamples:\n- `solve(125050)` returns `"1.250,50 TL"`\n- `solve(-125000)` returns `"-1.250,00 TL"`\n- `solve(5)` returns `"0,05 TL"`\n- `solve(123456789)` returns `"1.234.567,89 TL"`',
    cases: [
      {
        args: [125050],
        returns: "1.250,50 TL",
      },
      {
        args: [-125000],
        returns: "-1.250,00 TL",
      },
      {
        args: [5],
        returns: "0,05 TL",
      },
      {
        args: [123456789],
        returns: "1.234.567,89 TL",
      },
      {
        args: [0],
        returns: "0,00 TL",
      },
      {
        args: [-5],
        returns: "-0,05 TL",
      },
      {
        args: [100],
        returns: "1,00 TL",
      },
      {
        args: [99],
        returns: "0,99 TL",
      },
      {
        args: [1000],
        returns: "10,00 TL",
      },
      {
        args: [100000],
        returns: "1.000,00 TL",
      },
      {
        args: [99999999],
        returns: "999.999,99 TL",
      },
      {
        args: [-100],
        returns: "-1,00 TL",
      },
      {
        args: [9007199254740991],
        returns: "90.071.992.547.409,91 TL",
      },
      {
        args: [1234],
        returns: "12,34 TL",
      },
    ],
    referenceScratch:
      'export function solve(kurus: number): string {\n  const neg = kurus < 0;\n  const abs = Math.abs(kurus);\n  const whole = String(Math.floor(abs / 100)).replace(/\\B(?=(\\d{3})+$)/g, ".");\n  const frac = String(abs % 100).padStart(2, "0");\n  return `${neg ? "-" : ""}${whole},${frac} TL`;\n}',
  },
  {
    id: "us-phone-e164-with-extension",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "phone@3.1.75/dist/index.js#phone",
        differs:
          'for "817-569-8900 ext. 12" it strips every non-digit, gets 13 digits and returns an invalid result (isValid false, phoneNumber null) instead of "+18175698900;ext=12"; it also returns a result object rather than a string, accepts non-North-American numbers such as "+44 7911 123456", and rejects unlisted area codes such as (555)',
      },
    ],
    spec: 'Write `export function solve(input: string): string | null` that normalizes a US/Canada phone number, which may carry an extension, to E.164 form.\n\nRules:\n- Ignore whitespace at both ends of `input`.\n- The input may end with an extension: a marker `x`, `ext` or `ext.` (any letter case), optionally preceded and followed by spaces, then 1 to 6 digits. Nothing may follow those digits.\n- The rest (the number part) may contain only digits, spaces, hyphens, dots and parentheses, plus an optional `+` as its very first character. Any other character (letters included) makes the input invalid.\n- Its digits must be either exactly 10 digits, or exactly 11 digits starting with `1` (that `1` is the country code and is dropped). When the number part starts with `+`, it must be the 11-digit form starting with `1`.\n- The first of the 10 remaining digits (the area code\'s first digit) must not be `0` or `1`. No other check is made on the area code or exchange.\n- Return `"+1"` followed by the 10 digits; if there was an extension, append `";ext="` and the extension\'s digits exactly as written. Return `null` for any invalid input.\n\nExamples:\n- `solve("(817) 569-8900")` returns `"+18175698900"`\n- `solve("817-569-8900 ext. 12")` returns `"+18175698900;ext=12"`\n- `solve("+1 212.555.0100 x7")` returns `"+12125550100;ext=7"`\n- `solve("569-8900")` returns `null`',
    cases: [
      {
        args: ["(817) 569-8900"],
        returns: "+18175698900",
      },
      {
        args: ["817-569-8900 ext. 12"],
        returns: "+18175698900;ext=12",
      },
      {
        args: ["+1 212.555.0100 x7"],
        returns: "+12125550100;ext=7",
      },
      {
        args: ["569-8900"],
        returns: null,
      },
      {
        args: ["1 (817) 569-8900"],
        returns: "+18175698900",
      },
      {
        args: ["+44 7911 123456"],
        returns: null,
      },
      {
        args: ["(555) 234-5678"],
        returns: "+15552345678",
      },
      {
        args: ["(123) 456-7890"],
        returns: null,
      },
      {
        args: ["1-800-FLOWERS"],
        returns: null,
      },
      {
        args: ["212-555-0100 x1234567"],
        returns: null,
      },
      {
        args: ["2125550100"],
        returns: "+12125550100",
      },
      {
        args: ["817-569-8900Ext.3"],
        returns: "+18175698900;ext=3",
      },
      {
        args: ["21255501001"],
        returns: null,
      },
      {
        args: ["+212 555 0100"],
        returns: null,
      },
      {
        args: ["212-555-0100 x"],
        returns: null,
      },
      {
        args: ["  (780) 569-8900 EXT 45 "],
        returns: "+17805698900;ext=45",
      },
    ],
    referenceScratch:
      'export function solve(input: string): string | null {\n  const s = input.trim();\n  const m = /^(.*?)(?:\\s*(?:ext\\.?|x)\\s*(\\d{1,6}))?$/i.exec(s) as RegExpExecArray;\n  const main = m[1];\n  const ext = m[2];\n  if (!/^\\+?[\\d\\s().-]+$/.test(main)) return null;\n  const plus = main.startsWith("+");\n  let d = main.replace(/\\D/g, "");\n  if (d.length === 11 && d[0] === "1") d = d.slice(1);\n  else if (plus || d.length !== 10) return null;\n  if (d[0] === "0" || d[0] === "1") return null;\n  return "+1" + d + (ext !== undefined ? ";ext=" + ext : "");\n}',
  },
  {
    id: "strict-nanp-phone-field-check",
    class: "none",
    shape: "direct",
    size: "medium",
    hand: true,
    near: [
      {
        id: "@reallyuseful/phonenumber@2.0.0/build/src/valid.js#valid",
        differs:
          'On "tel:206-867-1234" (and "206_867_1234", "206+867+1234") it strips every non-digit and returns true; the job rejects any character other than digits, spaces, hyphens, dots, parentheses and a single leading "+", so the answer is false.',
      },
    ],
    spec: 'Write `export function solve(s: string): boolean` that strictly validates a US/Canadian phone number typed into a form field, returning `true` if it is acceptable and `false` otherwise.\n\nCharacters: the string may contain only digits, spaces, hyphens (`-`), dots (`.`) and parentheses (`(` `)`), plus at most one `+`, allowed only as the very first character of the string. Any other character anywhere (a letter, `:`, `/`, `_`, `!`, a `+` in any other position, etc.) makes the number invalid. Where the separators appear does not matter.\n\nDigits: take the digits alone, in order. There must be exactly 10 of them, or exactly 11 of which the first is `1` (that leading `1` is then dropped). Call the 10 digits the area code (digits 1-3), the exchange (digits 4-6) and the line (digits 7-10). The number is valid only if all of these hold:\n- the area code\'s first digit is 2-9; it does not end in `11`; and it does not end in `00` unless it is exactly `800`;\n- the exchange\'s first digit is 2-9;\n- the exchange may end in `11` only when the area code is one of the toll-free codes `800`, `888`, `877`, `866`, `855`, `844`, `833`;\n- if the exchange is `555`, the line must be `1212` or `4334`.\n\nExamples:\n- `solve("206.867.1234")` returns `true`\n- `solve("tel:206-867-1234")` returns `false`\n- `solve("+1 (206) 867-1234")` returns `true`\n- `solve("206-555-6666")` returns `false`',
    cases: [
      {
        args: ["206.867.1234"],
        returns: true,
      },
      {
        args: ["tel:206-867-1234"],
        returns: false,
      },
      {
        args: ["+1 (206) 867-1234"],
        returns: true,
      },
      {
        args: ["206-555-6666"],
        returns: false,
      },
      {
        args: ["206-123-4567"],
        returns: false,
      },
      {
        args: ["1-006-867-1234"],
        returns: false,
      },
      {
        args: ["800-411-1234"],
        returns: true,
      },
      {
        args: ["206-411-1234"],
        returns: false,
      },
      {
        args: ["212-555-1212"],
        returns: true,
      },
      {
        args: ["12068671234"],
        returns: true,
      },
      {
        args: ["206 867 1234 ext 5"],
        returns: false,
      },
      {
        args: ["900-867-1234"],
        returns: false,
      },
      {
        args: ["206+867+1234"],
        returns: false,
      },
      {
        args: ["206_867_1234"],
        returns: false,
      },
      {
        args: ["911"],
        returns: false,
      },
      {
        args: [" (206)867-1234 "],
        returns: true,
      },
    ],
    referenceScratch:
      'export function solve(s: string): boolean {\n  if (typeof s !== "string" || !/^\\+?[0-9 .()\\-]*$/.test(s)) return false;\n  let d = s.replace(/[^0-9]/g, "");\n  if (d.length === 11 && d[0] === "1") d = d.slice(1);\n  if (!/^[2-9]\\d\\d[2-9]\\d{6}$/.test(d)) return false;\n  const npa = d.slice(0, 3), nxx = d.slice(3, 6), st = d.slice(6);\n  if (npa.endsWith("11")) return false;\n  if (npa.endsWith("00") && npa !== "800") return false;\n  if (nxx.endsWith("11") && !["800", "888", "877", "866", "855", "844", "833"].includes(npa)) return false;\n  if (nxx === "555" && st !== "1212" && st !== "4334") return false;\n  return true;\n}',
  },
  {
    id: "html-escape-keep-existing-entities",
    class: "none",
    shape: "direct",
    size: "small",
    hand: true,
    near: [
      {
        id: "ip-address@10.7.7/dist/v6/helpers.js#escapeHtml",
        differs:
          'On "Tom &amp; Jerry <b>" it returns "Tom &amp;amp; Jerry &lt;b&gt;" (it escapes the & of every existing entity, e.g. "&#169;" becomes "&amp;#169;") instead of keeping "&amp;" unchanged.',
      },
    ],
    spec: 'Write `export function solve(s: string): string` that escapes text for safe insertion into HTML without double-escaping character references that are already there.\n\nReplace `<` with `&lt;`, `>` with `&gt;`, `"` with `&quot;` and `\'` with `&#39;`. Replace `&` with `&amp;`, except when that `&` starts an existing character reference, which is kept unchanged: `&` followed by a letter and then any letters or digits, then `;` (named, e.g. `&amp;`); `&#` followed by one or more decimal digits, then `;`; or `&#x` / `&#X` followed by one or more hex digits, then `;`. Whether a name is a real HTML entity does not matter, only this form. Every other character is unchanged.\n\nExamples:\n- `solve("Tom &amp; Jerry <b>")` returns `"Tom &amp; Jerry &lt;b&gt;"`\n- `solve("AT&T said \\"hi\\"")` returns `"AT&amp;T said &quot;hi&quot;"`\n- `solve("&#169; 2024 &#x1F600; it\'s")` returns `"&#169; 2024 &#x1F600; it&#39;s"`\n- `solve("&abc")` returns `"&amp;abc"`',
    cases: [
      {
        args: ["Tom &amp; Jerry <b>"],
        returns: "Tom &amp; Jerry &lt;b&gt;",
      },
      {
        args: ['AT&T said "hi"'],
        returns: "AT&amp;T said &quot;hi&quot;",
      },
      {
        args: ["&#169; 2024 &#x1F600; it's"],
        returns: "&#169; 2024 &#x1F600; it&#39;s",
      },
      {
        args: ["&abc"],
        returns: "&amp;abc",
      },
      {
        args: [""],
        returns: "",
      },
      {
        args: ["plain text"],
        returns: "plain text",
      },
      {
        args: ["a < b && c > d"],
        returns: "a &lt; b &amp;&amp; c &gt; d",
      },
      {
        args: ["&amp;amp;"],
        returns: "&amp;amp;",
      },
      {
        args: ["&nbsp;&copy;"],
        returns: "&nbsp;&copy;",
      },
      {
        args: ["& ;"],
        returns: "&amp; ;",
      },
      {
        args: ["&#;"],
        returns: "&amp;#;",
      },
      {
        args: ["&#x;"],
        returns: "&amp;#x;",
      },
      {
        args: ["&1abc;"],
        returns: "&amp;1abc;",
      },
      {
        args: ["<a href='x?a=1&b=2'>"],
        returns: "&lt;a href=&#39;x?a=1&amp;b=2&#39;&gt;",
      },
      {
        args: ["&#X41;&#65;&Alpha1;"],
        returns: "&#X41;&#65;&Alpha1;",
      },
      {
        args: ["already &lt;tag&gt;"],
        returns: "already &lt;tag&gt;",
      },
    ],
    referenceScratch:
      "export function solve(s: string): string {\n  return s\n    .replace(/&(?!(?:[A-Za-z][A-Za-z0-9]*|#[0-9]+|#[xX][0-9A-Fa-f]+);)/g, '&amp;')\n    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')\n    .replace(/\"/g, '&quot;')\n    .replace(/'/g, '&#39;');\n}",
  },
];
