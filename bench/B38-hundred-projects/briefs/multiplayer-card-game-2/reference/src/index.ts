type Seat = { playerId: string; ready: boolean } | null;
type Lobby = { seats: Seat[]; hostId: string | null; started: boolean };

export function lobbyCommand(lobby: Lobby, command: any) {
  const fail = (error: string) => ({ ok: false, error });
  if (lobby.started) return fail("ALREADY_STARTED");
  const seats = lobby.seats.map((s) => (s ? { ...s } : null));
  let { hostId, started } = lobby;
  const id: string = command.playerId;
  const i = seats.findIndex((s) => s?.playerId === id);
  if (command.type === "join") {
    if (i >= 0) return fail("ALREADY_SEATED");
    const free = seats.indexOf(null);
    if (free < 0) return fail("FULL");
    seats[free] = { playerId: id, ready: false };
    hostId ??= id;
  } else {
    if (i < 0) return fail("NOT_SEATED");
    if (command.type === "leave") {
      seats[i] = null;
      if (hostId === id) {
        hostId = [...seats.slice(i + 1), ...seats.slice(0, i)].find((s) => s)?.playerId ?? null;
      }
    } else if (command.type === "ready") {
      seats[i]!.ready = command.ready;
    } else {
      if (hostId !== id) return fail("NOT_HOST");
      if (seats.filter((s) => s).length < 2) return fail("NOT_ENOUGH_PLAYERS");
      if (seats.some((s) => s && s.playerId !== id && !s.ready)) return fail("NOT_READY");
      started = true;
    }
  }
  return { ok: true, lobby: { seats, hostId, started } };
}

export function viewFor(state: any, viewerId: string | null) {
  const you = state.players.some((p: any) => p.id === viewerId) ? viewerId : null;
  return {
    version: state.version,
    you,
    players: state.players.map((p: any) => ({
      id: p.id,
      handCount: p.hand.length,
      hand: p.id === you ? [...p.hand] : null,
    })),
    deckCount: state.deck.length,
    discardTop: state.discard.at(-1) ?? null,
    discardCount: state.discard.length,
    turn: state.turn,
  };
}

export function checkAction(session: any, message: any) {
  const { playerId, seq, baseVersion } = message;
  const reject = (reason: string) => ({ status: "reject", reason, session });
  if (!Object.hasOwn(session.lastSeq, playerId)) return reject("UNKNOWN_PLAYER");
  const last = session.lastSeq[playerId];
  if (seq <= last) return { status: "duplicate", session };
  if (seq > last + 1) return reject("GAP");
  if (baseVersion !== session.version) return reject("STALE");
  if (playerId !== session.turn) return reject("NOT_YOUR_TURN");
  return {
    status: "accept",
    session: { version: session.version + 1, turn: session.turn, lastSeq: { ...session.lastSeq, [playerId]: seq } },
  };
}

export function chargeTurn(clock: { baseMs: number; bankMs: number }, startedAt: number, now: number) {
  const over = Math.max(0, now - startedAt - clock.baseMs);
  const deadline = startedAt + clock.baseMs + clock.bankMs;
  return { expired: now > deadline, bankMs: Math.max(0, clock.bankMs - over), deadline };
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

function equal(a: any, b: any): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

export function diffState(prev: Record<string, any>, next: Record<string, any>) {
  const out: any[] = [];
  const walk = (a: Record<string, any>, b: Record<string, any>, path: string[]) => {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      const p = [...path, k];
      if (!Object.hasOwn(b, k)) out.push({ op: "remove", path: p });
      else if (!Object.hasOwn(a, k)) out.push({ op: "set", path: p, value: structuredClone(b[k]) });
      else if (isObj(a[k]) && isObj(b[k])) walk(a[k], b[k], p);
      else if (!equal(a[k], b[k])) out.push({ op: "set", path: p, value: structuredClone(b[k]) });
    }
  };
  walk(prev, next, []);
  return out;
}

export function applyPatch(state: Record<string, any>, patch: any[]) {
  const result = structuredClone(state);
  for (const { op, path, value } of patch) {
    if (path.length === 0) throw new Error("empty path");
    let target: any = result;
    for (const k of path.slice(0, -1)) {
      if (!Object.hasOwn(target, k) || !isObj(target[k])) throw new Error("bad path");
      target = target[k];
    }
    const key = path[path.length - 1];
    if (op === "set") target[key] = structuredClone(value);
    else {
      if (!Object.hasOwn(target, key)) throw new Error("missing key");
      delete target[key];
    }
  }
  return result;
}

export function catchUp(
  log: { version: number; event: string }[],
  clientVersion: number,
  currentVersion: number,
  maxReplay: number,
) {
  if (clientVersion === currentVersion) return { type: "up-to-date" };
  const snapshot = { type: "snapshot" };
  if (clientVersion < 0 || clientVersion > currentVersion) return snapshot;
  if (currentVersion - clientVersion > maxReplay) return snapshot;
  if (!log.some((e) => e.version === clientVersion + 1)) return snapshot;
  return { type: "replay", entries: log.filter((e) => e.version > clientVersion).map((e) => ({ ...e })) };
}
