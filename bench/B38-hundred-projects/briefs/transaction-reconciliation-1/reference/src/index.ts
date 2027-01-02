export interface Txn { id: string; date: string; amountCents: number; reference: string }
export type MatchType = "reference" | "amount-date" | "amount-mismatch";
export interface Match { bankId: string; ledgerId: string; type: MatchType }
export interface MatchResult { matches: Match[]; unmatchedBank: string[]; unmatchedLedger: string[] }
export type Discrepancy =
  | { kind: "amount-mismatch"; bankId: string; ledgerId: string; differenceCents: number }
  | { kind: "date-mismatch"; bankId: string; ledgerId: string; days: number }
  | { kind: "missing-in-ledger"; bankId: string; amountCents: number }
  | { kind: "missing-in-bank"; ledgerId: string; amountCents: number };
export interface Report {
  matchedCount: number; bankTotalCents: number; ledgerTotalCents: number;
  differenceCents: number; discrepancies: Discrepancy[];
}

export function parseAmount(text: string): number {
  let s = text.trim();
  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1);
  } else if (s.startsWith("-") || s.startsWith("+")) {
    negative = s[0] === "-";
    s = s.slice(1);
  }
  const m = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`invalid amount: ${text}`);
  const cents = Number(m[1].replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return negative && cents !== 0 ? -cents : cents;
}

function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`invalid date: ${date}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== date) throw new Error(`invalid date: ${date}`);
  return ms / 86_400_000;
}

export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from);
}

export function normalizeReference(reference: string): string {
  return reference
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .replace(/\d+/g, (run) => run.replace(/^0+(?=\d)/, ""));
}

export function findDuplicates(txns: Txn[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const t of txns) {
    const ref = normalizeReference(t.reference);
    if (!ref) continue;
    const key = `${t.date}|${t.amountCents}|${ref}`;
    const group = groups.get(key);
    if (group) group.push(t.id);
    else groups.set(key, [t.id]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

export function matchTransactions(bank: Txn[], ledger: Txn[], options: { dateWindowDays?: number } = {}): MatchResult {
  const window = options.dateWindowDays ?? 3;
  if (!Number.isInteger(window) || window < 0) throw new RangeError("invalid dateWindowDays");
  const prep = (t: Txn) => ({ t, day: dayNumber(t.date), ref: normalizeReference(t.reference) });
  type P = ReturnType<typeof prep>;
  const b = bank.map(prep);
  const l = ledger.map(prep);
  const found = new Map<string, Match>();
  const used = new Set<string>();
  const sameRef = (x: P, y: P) => x.ref !== "" && x.ref === y.ref;
  const sameAmount = (x: P, y: P) => x.t.amountCents === y.t.amountCents;
  const passes: [MatchType, (x: P, y: P) => boolean][] = [
    ["reference", (x, y) => sameAmount(x, y) && sameRef(x, y)],
    ["amount-date", sameAmount],
    ["amount-mismatch", (x, y) => !sameAmount(x, y) && sameRef(x, y)],
  ];
  for (const [type, eligible] of passes) {
    for (const x of b) {
      if (found.has(x.t.id)) continue;
      let best: P | undefined;
      for (const y of l) {
        const gap = Math.abs(x.day - y.day);
        if (used.has(y.t.id) || gap > window || !eligible(x, y)) continue;
        if (!best || gap < Math.abs(x.day - best.day)) best = y;
      }
      if (!best) continue;
      used.add(best.t.id);
      found.set(x.t.id, { bankId: x.t.id, ledgerId: best.t.id, type });
    }
  }
  return {
    matches: bank.flatMap((t) => found.get(t.id) ?? []),
    unmatchedBank: bank.filter((t) => !found.has(t.id)).map((t) => t.id),
    unmatchedLedger: ledger.filter((t) => !used.has(t.id)).map((t) => t.id),
  };
}

export function buildReport(bank: Txn[], ledger: Txn[], result: MatchResult): Report {
  const b = new Map(bank.map((t) => [t.id, t]));
  const l = new Map(ledger.map((t) => [t.id, t]));
  const total = (ts: Txn[]) => ts.reduce((sum, t) => sum + t.amountCents, 0);
  const discrepancies: Discrepancy[] = [];
  for (const { bankId, ledgerId, type } of result.matches) {
    const x = b.get(bankId)!;
    const y = l.get(ledgerId)!;
    if (type === "amount-mismatch") {
      discrepancies.push({ kind: type, bankId, ledgerId, differenceCents: x.amountCents - y.amountCents });
    } else if (x.date !== y.date) {
      discrepancies.push({ kind: "date-mismatch", bankId, ledgerId, days: daysBetween(y.date, x.date) });
    }
  }
  for (const id of result.unmatchedBank) {
    discrepancies.push({ kind: "missing-in-ledger", bankId: id, amountCents: b.get(id)!.amountCents });
  }
  for (const id of result.unmatchedLedger) {
    discrepancies.push({ kind: "missing-in-bank", ledgerId: id, amountCents: l.get(id)!.amountCents });
  }
  const bankTotalCents = total(bank);
  const ledgerTotalCents = total(ledger);
  return {
    matchedCount: result.matches.filter((m) => m.type !== "amount-mismatch").length,
    bankTotalCents,
    ledgerTotalCents,
    differenceCents: bankTotalCents - ledgerTotalCents,
    discrepancies,
  };
}
