# Roguelike core: packs, gear, turns, growth and the graveyard

Implement the rules below in TypeScript in `src/index.ts` (you may add other files under `src/`). Use only the standard library. Export each of the seven functions by name.

Everything is pure logic. No function may modify any of its arguments (including nested arrays and objects); results are returned as values. Only the errors described here need to be detected; otherwise you may assume inputs are well formed. Where a `RangeError` or `Error` is named, the function must throw an instance of it. "Non-negative integer" means a whole number 0 or greater; "positive integer" means 1 or greater.

## 1. Picking up items

`addToInventory(inventory, item, rules)`

- `inventory`: `{ id: string; quantity: number }[]`, one element per occupied slot.
- `item`: `{ id: string; quantity: number }`, what is being picked up.
- `rules`: `{ maxStack: number; maxSlots: number }`.
- Returns `{ inventory: { id: string; quantity: number }[]; leftover: number }`.

First top up existing stacks with the same `id`, in inventory order, each up to `maxStack`. Then put what remains into new stacks of at most `maxStack`, appended at the end, for as long as the inventory has fewer than `maxSlots` stacks. Whatever still does not fit is `leftover` (0 if everything fitted). Existing stacks keep their order. A stack already holding `maxStack` or more is left as it is. A full inventory can still accept items into partial stacks. A quantity of 0 changes nothing.

Throws `RangeError` if `item.quantity` or `maxSlots` is not a non-negative integer, or `maxStack` is not a positive integer.

Examples:
- `addToInventory([{id:"arrow",quantity:8}], {id:"arrow",quantity:15}, {maxStack:10,maxSlots:3})` → `{inventory:[{id:"arrow",quantity:10},{id:"arrow",quantity:10},{id:"arrow",quantity:3}], leftover:0}`
- `addToInventory([{id:"bread",quantity:2}], {id:"gem",quantity:4}, {maxStack:3,maxSlots:2})` → `{inventory:[{id:"bread",quantity:2},{id:"gem",quantity:3}], leftover:1}`

## 2. Stats with equipment

`effectiveStats(base, equipment)`

- `base`: `{ attack: number; defense: number; maxHp: number }`.
- `equipment`: array of `{ slot: "weapon" | "armor" | "ring"; attack?: number; defense?: number; maxHp?: number }`.
- Returns `{ attack, defense, maxHp }`.

Each stat is the base value plus the sum of that stat over all equipment (a missing stat counts as 0; bonuses may be negative, for cursed gear). Only after everything is summed, `attack` and `defense` are raised to at least 0 and `maxHp` to at least 1.

At most one weapon, one armor and two rings may be worn; more than that throws `Error`.

Examples:
- `effectiveStats({attack:3,defense:1,maxHp:20}, [{slot:"weapon",attack:4},{slot:"ring",maxHp:5},{slot:"ring",defense:2}])` → `{attack:7,defense:3,maxHp:25}`
- `effectiveStats({attack:2,defense:1,maxHp:10}, [{slot:"weapon",attack:-5},{slot:"armor",defense:3,maxHp:-30}])` → `{attack:0,defense:4,maxHp:1}`

## 3. Status effects at end of turn

`tickStatuses(actor)`

- `actor`: `{ hp: number; maxHp: number; statuses: { kind: "poison" | "regen" | "haste"; power: number; turns: number }[] }`, with `1 <= hp <= maxHp` and every `turns` a positive integer.
- Returns `{ hp: number; statuses: (same shape)[]; died: boolean }`.

Apply the statuses one at a time in array order: `poison` subtracts `power` from hp; `regen` adds `power` but never takes hp above `maxHp`; `haste` does not change hp. If hp drops to 0 or below at any point, the actor dies at once: later statuses are not applied (a later regen cannot save them), and the result is `hp: 0`, `statuses: []`, `died: true`.

Otherwise every status loses one turn, those reaching 0 turns are removed (the others keep their order), and `died` is `false`. A status still has its effect on its last turn.

Examples:
- `tickStatuses({hp:10,maxHp:12,statuses:[{kind:"regen",power:5,turns:1},{kind:"poison",power:3,turns:2}]})` → `{hp:9, statuses:[{kind:"poison",power:3,turns:1}], died:false}`
- `tickStatuses({hp:2,maxHp:12,statuses:[{kind:"poison",power:2,turns:4},{kind:"regen",power:5,turns:3}]})` → `{hp:0, statuses:[], died:true}`

## 4. Turn order by speed

`turnOrder(actors, count)`

- `actors`: `{ id: string; speed: number; energy: number }[]`, with unique ids and non-negative integer energy.
- `count`: how many actions to schedule.
- Returns `{ order: string[]; actors: { id, speed, energy }[] }`.

Repeat until `order` holds `count` ids:

- If any actor has energy of at least 100, the one with the most energy acts (ties go to the one earliest in `actors`): its id is appended to `order` and its energy drops by 100.
- Otherwise time advances one tick: every actor gains its `speed` in energy.

Stop as soon as the `count`-th action is taken (no further ticks). The returned `actors` are in their original order with their energy at that moment. A `count` of 0 returns an empty order and unchanged energies. A fast actor may act several times in a row.

Throws `RangeError` if `count` is not a non-negative integer, if any `speed` is not a positive integer, or if `actors` is empty while `count` is above 0. (Empty `actors` with `count` 0 is valid.)

Examples:
- `turnOrder([{id:"hero",speed:100,energy:0},{id:"bat",speed:200,energy:0}], 3)` → `{order:["bat","hero","bat"], actors:[{id:"hero",speed:100,energy:0},{id:"bat",speed:200,energy:0}]}`
- `turnOrder([{id:"a",speed:60,energy:0},{id:"b",speed:50,energy:0}], 2)` → `{order:["a","b"], actors:[{id:"a",speed:60,energy:20},{id:"b",speed:50,energy:0}]}`

## 5. Experience and levels

`gainExperience(hero, amount)`

- `hero`: `{ level: number; xp: number; hp: number; maxHp: number }`. `xp` is progress toward the next level, not a lifetime total.
- Returns `{ level, xp, hp, maxHp, levelsGained }`.

Going from level `L` to `L + 1` costs `50 * L` xp. Add `amount` to `xp`, then level up repeatedly while the cost can be paid, carrying the surplus over. Each level gained adds 5 to `maxHp` and 5 to `hp` (it is not a full heal). The highest level is 20: on reaching it, or if already there, `xp` is 0 and any surplus is discarded.

Throws `RangeError` if `amount` is not a non-negative integer.

Examples:
- `gainExperience({level:1,xp:40,hp:7,maxHp:20}, 130)` → `{level:3,xp:20,hp:17,maxHp:30,levelsGained:2}`
- `gainExperience({level:19,xp:900,hp:50,maxHp:110}, 500)` → `{level:20,xp:0,hp:55,maxHp:115,levelsGained:1}`

## 6. Naming unidentified items

`displayName(item, knowledge)`

- `item`: `{ kind: "potion" | "scroll"; type: string; quantity: number }`.
- `knowledge`: `{ appearances: Record<string, string>; identified: string[] }`. `appearances` maps an item `type` to its disguise: a colour or texture for potions, a label for scrolls.
- Returns a string.

The noun phrase is:

| | identified (`type` is in `identified`) | unidentified |
|---|---|---|
| potion | `potion of <type>` | `<appearance> potion` |
| scroll | `scroll of <type>` | `scroll labelled <appearance>` |

With a quantity of 1, prefix `an ` if the phrase begins with a vowel (a, e, i, o, u, either case), otherwise `a `. With a larger quantity, prefix the number and a space, and make the word `potion` or `scroll` plural by adding `s`.

Throws `RangeError` if `quantity` is not a positive integer. Throws `Error` if the item is unidentified and `appearances` has no entry for its type. An identified item needs no appearance.

Examples, with `knowledge = {appearances:{healing:"amber",fire:"ZELGO"}, identified:[]}`:
- `displayName({kind:"potion",type:"healing",quantity:1}, knowledge)` → `"an amber potion"`
- `displayName({kind:"scroll",type:"fire",quantity:2}, knowledge)` → `"2 scrolls labelled ZELGO"`

## 7. The graveyard (high-score table)

`recordRun(table, run, limit)`

- `table`: `{ name: string; score: number; turns: number }[]`, already ranked best first.
- `run`: `{ name: string; depth: number; gold: number; kills: number; turns: number; won: boolean }`.
- `limit`: maximum number of entries kept.
- Returns `{ table: { name, score, turns }[]; rank: number | null }`.

The run's score is `depth * 100 + gold + kills * 10`, plus 1000 if `won`. Entries rank by higher score first, then by fewer turns. A new run that equals an existing entry on both goes after it. Insert the run, keep only the first `limit` entries, and return the new run's position counting from 1, or `null` if it did not make the cut. Names may repeat.

Throws `RangeError` if `limit` is not a non-negative integer.

Examples, with `table = [{name:"Ada",score:900,turns:300},{name:"Bo",score:500,turns:200}]`:
- `recordRun(table, {name:"Cy",depth:3,gold:150,kills:5,turns:180,won:false}, 3)` → `{table:[{name:"Ada",score:900,turns:300},{name:"Cy",score:500,turns:180},{name:"Bo",score:500,turns:200}], rank:2}`
- `recordRun(table, {name:"Dee",depth:1,gold:0,kills:0,turns:10,won:false}, 2)` → `{table:[{name:"Ada",score:900,turns:300},{name:"Bo",score:500,turns:200}], rank:null}`
