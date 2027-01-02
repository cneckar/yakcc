export function decodeFrames(bytes: number[]) {
  const frames: number[][] = [];
  let errors = 0;
  let start = -1;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x02) {
      if (start >= 0) errors++;
      start = i;
    } else if (b === 0x03 && start >= 0) {
      if (i + 1 >= bytes.length) break;
      const payload = bytes.slice(start + 1, i);
      if (payload.reduce((a, c) => a ^ c, 0x03) === bytes[i + 1]) frames.push(payload);
      else errors++;
      start = -1;
      i++;
    }
  }
  return { frames, rest: start >= 0 ? bytes.slice(start) : [], errors };
}

export function parseTrack2(raw: string) {
  const m = /^;(\d{12,19})=(\d{2})(\d{2})(\d{3})(\d*)\?$/.exec(raw);
  if (!m) throw new Error("format");
  const [, pan, yy, mm, serviceCode, discretionary] = m;
  const sum = [...pan].reverse().reduce((s, ch, i) => {
    let d = Number(ch) * (i % 2 ? 2 : 1);
    if (d > 9) d -= 9;
    return s + d;
  }, 0);
  if (sum % 10) throw new Error("checksum");
  const expiryMonth = Number(mm);
  if (expiryMonth < 1 || expiryMonth > 12) throw new Error("expiry");
  return { pan, expiryMonth, expiryYear: 2000 + Number(yy), serviceCode, discretionary };
}

export function maskPan(pan: string): string {
  const masked = "*".repeat(pan.length - 4) + pan.slice(-4);
  return masked.match(/.{1,4}/g)!.join(" ");
}

export function isExpired(card: { expiryMonth: number; expiryYear: number }, year: number, month: number): boolean {
  return year * 12 + month > card.expiryYear * 12 + card.expiryMonth;
}

export function decodePrinterStatus(status: number) {
  if (!Number.isInteger(status) || status < 0 || status > 255) throw new RangeError("status");
  const order: [number, string][] = [[2, "cover-open"], [0, "paper-out"], [3, "cutter-jam"], [4, "overheated"], [1, "paper-low"]];
  let problems = order.filter(([bit]) => status & (1 << bit)).map(([, n]) => n);
  if (problems.includes("paper-out")) problems = problems.filter((p) => p !== "paper-low");
  return { canPrint: problems.every((p) => p === "paper-low"), problems };
}

export function kioskMode(devices: { printerStatus: number | null; reader: "ok" | "fault" | "offline" }) {
  const { printerStatus, reader } = devices;
  const printer = printerStatus === null
    ? { canPrint: false, problems: ["printer-offline"] }
    : decodePrinterStatus(printerStatus);
  const receipt = printer.canPrint ? "print" : "screen";
  const mode = reader !== "ok" ? "out-of-service" : printer.canPrint ? "ready" : "degraded";
  const notices = [...(reader === "ok" ? [] : [`reader-${reader}`]), ...printer.problems];
  return { mode, receipt, notices };
}

export function enterAmount(keys: string[], maxCents: number): number {
  let amount = 0;
  for (const key of keys) {
    if (key === "clear") amount = 0;
    else if (key === "back") amount = Math.floor(amount / 10);
    else if (/^(\d|00)$/.test(key)) {
      const next = amount * 10 ** key.length + Number(key);
      if (next <= maxCents) amount = next;
    } else throw new Error("unknown key");
  }
  return amount;
}

export function sessionState(activity: number[], now: number, limits: { warnAfterMs: number; expireAfterMs: number }) {
  const { warnAfterMs, expireAfterMs } = limits;
  if (!(warnAfterMs > 0 && warnAfterMs < expireAfterMs)) throw new RangeError("limits");
  if (activity.length === 0) throw new Error("no activity");
  const idle = now - activity[activity.length - 1];
  const lapsed = activity.some((t, i) => i > 0 && t - activity[i - 1] >= expireAfterMs);
  if (lapsed || idle >= expireAfterMs) return { state: "expired", remainingMs: 0 };
  return { state: idle >= warnAfterMs ? "warning" : "active", remainingMs: expireAfterMs - idle };
}
