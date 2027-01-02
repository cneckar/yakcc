# Multiplayer card game: lobby, hidden information and state sync

Implement the server-side logic below in TypeScript. Create `src/index.ts` (you may add other files under `src/`) and export the functions named here from `src/index.ts`. Use only the language's standard library. Everything is pure: no function may modify its arguments, and there is no network, clock or randomness.

Property names below are exact. Returned objects contain exactly the properties described, no extras. Inputs are well-formed unless a rule says otherwise.

## 1. `lobbyCommand(lobby, command)`

A lobby is `{ seats, hostId, started }`. `seats` is a fixed-length array (2 or more entries) in which each entry is `null` (empty) or `{ playerId: string, ready: boolean }`. `hostId` is a string or `null`. `started` is a boolean.

A command is one of `{ type: "join", playerId }`, `{ type: "leave", playerId }`, `{ type: "ready", playerId, ready }` or `{ type: "start", playerId }`.

Returns `{ ok: true, lobby }` with the new lobby, or `{ ok: false, error }` with an error string. It never throws. If the lobby has already started, every command fails with `"ALREADY_STARTED"`, before any other check.

- **join**: fails with `"ALREADY_SEATED"` if the player holds a seat (checked first), else `"FULL"` if there is no empty seat. Otherwise the player takes the lowest-index empty seat with `ready: false`. If `hostId` is `null`, the player becomes host.
- **leave**: fails with `"NOT_SEATED"` if the player holds no seat. Otherwise their seat becomes `null` (other players do not move). If they were host, the new host is the player in the first occupied seat found by searching forward from the vacated index, wrapping around to the start; if nobody is left, `hostId` is `null`.
- **ready**: fails with `"NOT_SEATED"` if the player holds no seat. Otherwise sets their `ready` to the given value. Setting the value it already has succeeds.
- **start**: checks in this order: `"NOT_SEATED"`; `"NOT_HOST"`; `"NOT_ENOUGH_PLAYERS"` if fewer than 2 seats are occupied; `"NOT_READY"` if any seated player other than the host has `ready: false` (the host's own flag is ignored). On success `started` becomes `true` and nothing else changes.

## 2. `viewFor(state, viewerId)`

Produces what one client is allowed to see. The state is `{ version: number, players: { id: string, hand: string[] }[], deck: string[], discard: string[], turn: string }`. `viewerId` is a string or `null` (spectator).

Returns `{ version, you, players, deckCount, discardTop, discardCount, turn }`:

- `you` is `viewerId` if it is the id of one of the players, otherwise `null`.
- `players` keeps the original order; each entry is `{ id, handCount, hand }`, where `hand` is a copy of the cards (a new array, same order) for the viewer's own entry and `null` for everyone else.
- `deckCount` and `discardCount` are the pile sizes. `discardTop` is the last element of `discard`, or `null` if it is empty.

## 3. `checkAction(session, message)`

Guards against resent, out-of-order and outdated client messages. A session is `{ version: number, turn: string, lastSeq: { [playerId]: number } }`; `lastSeq` has one key for every player (0 means nothing accepted yet). A message is `{ playerId: string, seq: number, baseVersion: number }`.

Apply these checks in order; the first that matches decides the result:

1. `playerId` is not an own key of `lastSeq` (so `"toString"` is unknown unless actually listed): `{ status: "reject", reason: "UNKNOWN_PLAYER", session }`
2. `seq` is less than or equal to the player's last accepted seq: `{ status: "duplicate", session }`
3. `seq` is more than one above it: `{ status: "reject", reason: "GAP", session }`
4. `baseVersion` differs from `session.version` (older or newer): `{ status: "reject", reason: "STALE", session }`
5. `playerId` is not `turn`: `{ status: "reject", reason: "NOT_YOUR_TURN", session }`
6. Otherwise `{ status: "accept", session }`.

For duplicate and reject, the returned session is equal to the input (the seq is not consumed). For accept, `version` is one higher, that player's `lastSeq` equals the message's `seq`, and `turn` is unchanged.

## 4. `chargeTurn(clock, startedAt, now)`

Each turn gives a player a free base time, after which their reserve "time bank" drains. `clock` is `{ baseMs, bankMs }` (non-negative integers); `startedAt` and `now` are millisecond timestamps.

Returns `{ expired, bankMs, deadline }`:

- Elapsed time is `now - startedAt`, treated as 0 if negative.
- The returned `bankMs` is the original bank minus the time elapsed beyond `baseMs` (nothing is subtracted while within the base time), never below 0.
- `deadline` is `startedAt + baseMs + original bankMs`.
- `expired` is `true` only if `now` is strictly after the deadline. At exactly the deadline the turn is not expired (and the returned bank is 0).

## 5. `diffState(prev, next)` and `applyPatch(state, patch)`

State is a plain object holding JSON values (strings, finite numbers, booleans, `null`, arrays, plain objects). A patch is an array of operations: `{ op: "set", path, value }` or `{ op: "remove", path }`, where `path` is an array of object keys starting at the root.

`diffState(prev, next)` returns the patch turning `prev` into `next`:

- At each object, take the union of both objects' keys in ascending default string sort order, finishing everything under one key before moving to the next.
- A key only in `prev` gives `remove`. A key only in `next` gives one `set` with the whole value.
- A key in both: if both values are plain objects (not arrays, not `null`), recurse into them. Otherwise, if the values differ, give one `set` with the new value; if they are equal, give nothing.
- Arrays are never diffed element by element. Equality is deep and structural: arrays need the same length and equal elements in order; objects (including those inside arrays) need the same keys and equal values, regardless of key order.
- Equal states give `[]`.

`applyPatch(state, patch)` returns a new state with the operations applied in order. It throws an `Error` if any operation has an empty path, if any key before the last one in a path is missing or does not hold a plain object, or if `remove` names a key that does not exist. `set` adds or replaces the last key.

## 6. `catchUp(log, clientVersion, currentVersion, maxReplay)`

Decides how to bring a reconnecting client up to date. `log` is an array of `{ version: number, event: string }` with consecutive ascending versions; older entries may have been trimmed, and if it is non-empty its last version is `currentVersion`.

Apply in order:

1. `clientVersion` equals `currentVersion`: `{ type: "up-to-date" }`
2. `clientVersion` is negative or greater than `currentVersion`: `{ type: "snapshot" }`
3. More than `maxReplay` versions are missing (`currentVersion - clientVersion > maxReplay`): `{ type: "snapshot" }`
4. The log lacks the entry for version `clientVersion + 1` (including an empty log): `{ type: "snapshot" }`
5. Otherwise `{ type: "replay", entries }`: the log entries with version greater than `clientVersion`, in order.

## Examples

Below, `A` means `{playerId:"a", ready:false}` and `B` means `{playerId:"b", ready:false}`.

```
lobbyCommand({seats:[null,null], hostId:null, started:false}, {type:"join", playerId:"a"})
  -> {ok:true, lobby:{seats:[A,null], hostId:"a", started:false}}
lobbyCommand({seats:[A,B], hostId:"a", started:false}, {type:"start", playerId:"a"})
  -> {ok:false, error:"NOT_READY"}

viewFor({version:3, players:[{id:"a",hand:["2H"]},{id:"b",hand:["KS","4D"]}], deck:["9C"], discard:["5H","7H"], turn:"b"}, "a")
  -> {version:3, you:"a", players:[{id:"a",handCount:1,hand:["2H"]},{id:"b",handCount:2,hand:null}], deckCount:1, discardTop:"7H", discardCount:2, turn:"b"}
viewFor({version:0, players:[{id:"a",hand:[]}], deck:[], discard:[], turn:"a"}, null)
  -> {version:0, you:null, players:[{id:"a",handCount:0,hand:null}], deckCount:0, discardTop:null, discardCount:0, turn:"a"}

checkAction({version:5, turn:"a", lastSeq:{a:2,b:0}}, {playerId:"a", seq:3, baseVersion:5})
  -> {status:"accept", session:{version:6, turn:"a", lastSeq:{a:3,b:0}}}
checkAction({version:5, turn:"a", lastSeq:{a:2,b:0}}, {playerId:"b", seq:1, baseVersion:4})
  -> {status:"reject", reason:"STALE", session:{version:5, turn:"a", lastSeq:{a:2,b:0}}}

chargeTurn({baseMs:1000, bankMs:5000}, 100, 2100)  -> {expired:false, bankMs:4000, deadline:6100}
chargeTurn({baseMs:1000, bankMs:5000}, 100, 7000)  -> {expired:true, bankMs:0, deadline:6100}

diffState({a:1, b:{c:2, d:3}}, {a:1, b:{c:4}, e:[1]})
  -> [{op:"set",path:["b","c"],value:4}, {op:"remove",path:["b","d"]}, {op:"set",path:["e"],value:[1]}]
diffState({h:[1,2]}, {h:[2,1]})  -> [{op:"set",path:["h"],value:[2,1]}]

applyPatch({a:{b:1}}, [{op:"set",path:["a","c"],value:2}])  -> {a:{b:1,c:2}}
applyPatch({a:1, b:2}, [{op:"remove",path:["a"]}])  -> {b:2}

catchUp([{version:4,event:"x"},{version:5,event:"y"}], 4, 5, 10)  -> {type:"replay", entries:[{version:5,event:"y"}]}
catchUp([{version:4,event:"x"},{version:5,event:"y"}], 2, 5, 10)  -> {type:"snapshot"}
```
