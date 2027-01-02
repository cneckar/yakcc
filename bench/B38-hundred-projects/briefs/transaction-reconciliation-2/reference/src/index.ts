type Amt = { amountCents: number };

export function checkRunningBalance(openingCents: number, lines: { id: string; amountCents: number; balanceCents: number }[]) {
  const breaks: { id: string; expectedCents: number; actualCents: number }[] = [];
  let prev = openingCents;
  for (const l of lines) {
    const expectedCents = prev + l.amountCents;
    if (expectedCents !== l.balanceCents) breaks.push({ id: l.id, expectedCents, actualCents: l.balanceCents });
    prev = l.balanceCents;
  }
  return { breaks, closingCents: prev };
}

const day = (d: string) => Date.parse(d + "T00:00:00Z") / 86400000;

export function findDuplicates(lines: { id: string; date: string; amountCents: number; description: string }[], windowDays: number): string[][] {
  if (!Number.isInteger(windowDays) || windowDays < 0) throw new RangeError("windowDays");
  const sorted = lines.map((l, i) => ({ ...l, i, d: day(l.date) })).sort((a, b) => a.d - b.d || a.i - b.i);
  const current = new Map<string, (typeof sorted)[number][]>();
  const groups: (typeof sorted)[number][][] = [];
  for (const l of sorted) {
    const key = JSON.stringify([l.amountCents, l.description.trim().replace(/\s+/g, " ").toLowerCase()]);
    const g = current.get(key);
    if (g && l.d - g[g.length - 1].d <= windowDays) g.push(l);
    else {
      const ng = [l];
      current.set(key, ng);
      groups.push(ng);
    }
  }
  return groups.filter((g) => g.length > 1).map((g) => g.map((l) => l.id));
}

export function findSplitMatch(targetCents: number, candidates: { id: string; amountCents: number }[], maxParts: number): string[] | null {
  if (!Number.isInteger(maxParts) || maxParts < 2) throw new RangeError("maxParts");
  if (targetCents === 0) return null;
  const usable = candidates.filter((c) => c.amountCents !== 0 && c.amountCents > 0 === targetCents > 0);
  const search = (from: number, left: number, rest: number): string[] | null => {
    if (left === 0) return rest === 0 ? [] : null;
    for (let i = from; i < usable.length; i++) {
      const found = search(i + 1, left - 1, rest - usable[i].amountCents);
      if (found) return [usable[i].id, ...found];
    }
    return null;
  };
  for (let n = 2; n <= Math.min(maxParts, usable.length); n++) {
    const found = search(0, n, targetCents);
    if (found) return found;
  }
  return null;
}

export function classifyDifference(bankCents: number, ledgerCents: number, toleranceCents: number) {
  if (toleranceCents < 0) throw new RangeError("toleranceCents");
  if (bankCents === ledgerCents) return "match";
  if (bankCents === -ledgerCents) return "sign-flipped";
  const sameSign = Math.sign(bankCents) === Math.sign(ledgerCents);
  const a = Math.abs(bankCents), b = Math.abs(ledgerCents);
  if (sameSign && [10, 100].some((f) => a === b * f || b === a * f)) return "decimal-shift";
  const s = String(a), t = String(b);
  if (sameSign && s.length === t.length) {
    const d = [...s].map((_, i) => i).filter((i) => s[i] !== t[i]);
    if (d.length === 2 && d[1] === d[0] + 1 && s[d[0]] === t[d[1]] && s[d[1]] === t[d[0]]) return "transposed";
  }
  return Math.abs(bankCents - ledgerCents) <= toleranceCents ? "small-difference" : "mismatch";
}

export function ageOutstanding(items: { id: string; date: string; amountCents: number }[], asOf: string, bounds: number[]) {
  if (bounds.length === 0 || bounds.some((b, i) => !Number.isInteger(b) || b < 0 || (i > 0 && b <= bounds[i - 1]))) {
    throw new RangeError("bounds");
  }
  const out = [...bounds, Infinity].map((end, i) => {
    const start = i === 0 ? 0 : bounds[i - 1] + 1;
    return { label: end === Infinity ? `${start}+` : `${start}-${end}`, count: 0, totalCents: 0 };
  });
  for (const it of items) {
    const age = Math.max(0, day(asOf) - day(it.date));
    const i = bounds.findIndex((b) => age <= b);
    const bucket = out[i < 0 ? bounds.length : i];
    bucket.count++;
    bucket.totalCents += it.amountCents;
  }
  return out;
}

export function buildBridge(input: { statementClosingCents: number; ledgerClosingCents: number; unmatchedBank: Amt[]; unmatchedLedger: Amt[] }) {
  const sum = (xs: Amt[]) => xs.reduce((s, x) => s + x.amountCents, 0);
  const adjustedBankCents = input.statementClosingCents + sum(input.unmatchedLedger);
  const adjustedLedgerCents = input.ledgerClosingCents + sum(input.unmatchedBank);
  const differenceCents = adjustedBankCents - adjustedLedgerCents;
  return { adjustedBankCents, adjustedLedgerCents, differenceCents, reconciled: differenceCents === 0 };
}
