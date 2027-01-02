# Warehouse load core: incremental extract, transform and load logic

Create `src/core.py`, using only the Python standard library. It holds the pure logic of a warehouse ETL job: no database, files, network or clock. Define the six functions below.

General rules:
- A "row" is a `dict` with string keys. No function may modify its arguments (lists or the dicts in them).
- A "key" is the tuple of a row's values for the fields in `keys` (a list of field names). In every function that takes `keys`, raise `ValueError` if `keys` is empty, or if any row that the function is given (in any of its row lists) lacks a key field or has `None` in it.

## 1. `select_incremental(rows, field, watermark, lookback=0)`
Picks the rows to extract since the last run. `field` names an integer change marker in each row; `watermark` is an integer or `None` (first run); `lookback` is a non-negative integer that re-reads late arrivals.

- Rows where `field` is missing or `None` are never selected.
- If `watermark` is `None`, every other row is selected (`lookback` has no effect). Otherwise a row is selected when its value is strictly greater than `watermark - lookback`.
- Selected rows are sorted by the value, ascending; rows with equal values keep their input order.
- Returns the tuple `(selected, new_watermark)`. `new_watermark` is the larger of `watermark` and the largest selected value, so it never moves backwards. If nothing is selected it equals `watermark` (possibly `None`).
- A negative `lookback` raises `ValueError`.

```python
select_incremental([{"id": 1, "v": 12}, {"id": 2, "v": 10}, {"id": 3, "v": None}], "v", 10)
# ([{"id": 1, "v": 12}], 12)
select_incremental([{"id": 1, "v": 9}, {"id": 2, "v": 8}], "v", 10, lookback=2)
# ([{"id": 1, "v": 9}], 10)
```

## 2. `coerce_row(row, schema)`
Maps and type-converts one source row. `schema` is a dict from target field name to a spec dict: `"type"` (one of `"str"`, `"int"`, `"bool"`, `"date"`), and optionally `"source"` (source field name; defaults to the target name), `"required"` (default `False`) and `"default"`.

- A value is **empty** if the source field is absent, is `None`, or is a string that is blank after stripping whitespace.
- Empty value: if the spec has a `"default"` key, use that default unchanged (even if the field is required). Otherwise, if required, it is a `"missing"` error; otherwise the result is `None`.
- Non-empty values (strings are stripped of surrounding whitespace first):
  - `str`: only strings are accepted; the result is the stripped string.
  - `int`: an `int` (but not a `bool`), or a string made of an optional `+` or `-` followed by one or more ASCII digits `0-9`. The result is an `int`.
  - `bool`: a `bool`; the integers `0` or `1`; or one of the strings `true`, `false`, `yes`, `no`, `1`, `0` in any letter case. The result is a `bool`.
  - `date`: only a string of exactly the form `YYYY-MM-DD` that is a real calendar date. The result is that stripped string.
  - Anything else is an `"invalid"` error.
- Returns `(clean, errors)`. `errors` is a list of `(target_field, code)` tuples in schema order, covering every failing field. With no errors, `clean` is a dict holding exactly the schema's target fields; with any error, `clean` is `None`.
- A spec with any other type raises `ValueError`, whatever the row contains.

```python
coerce_row({"ID": " 007 ", "active": "Yes", "x": 1},
           {"id": {"type": "int", "source": "ID", "required": True},
            "active": {"type": "bool"},
            "region": {"type": "str", "default": "n/a"}})
# ({"id": 7, "active": True, "region": "n/a"}, [])
coerce_row({"day": "2023-02-29", "n": "1.5"},
           {"day": {"type": "date"}, "n": {"type": "int"}, "who": {"type": "str", "required": True}})
# (None, [("day", "invalid"), ("n", "invalid"), ("who", "missing")])
```

## 3. `dedupe_latest(rows, keys, order_by)`
Keeps one row per key: the one with the greatest value in field `order_by`.

- A missing or `None` `order_by` value ranks below every real value.
- On a tie (including all missing), the row that comes later in the input wins.
- The result lists the winners in the order in which their keys **first** appeared in the input.

```python
dedupe_latest([{"id": 1, "t": 5, "n": "a"}, {"id": 2, "t": 1, "n": "b"}, {"id": 1, "t": 3, "n": "c"}], ["id"], "t")
# [{"id": 1, "t": 5, "n": "a"}, {"id": 2, "t": 1, "n": "b"}]
dedupe_latest([{"id": 1, "t": None, "n": "a"}, {"id": 1, "n": "b"}], ["id"], "t")
# [{"id": 1, "n": "b"}]
```

## 4. `plan_upsert(source, target, keys, compare=None, delete_missing=False)`
Compares incoming rows with the rows already in the target table.

- Returns a dict with exactly the keys `"insert"`, `"update"`, `"unchanged"` and `"delete"`, each a list.
- A source row whose key is not in the target goes to `insert`. Otherwise it goes to `update` if any compared field differs (`!=`), else to `unchanged`. All three lists hold the **source** rows, in source order.
- The compared fields are those in `compare`; if `compare` is `None`, they are all non-key fields of that source row (so extra fields found only in the target are ignored). A field absent from a row counts as `None`.
- If `delete_missing` is true, `delete` holds the target rows whose key is not in the source, in target order; otherwise it is empty.
- The same key appearing twice in `source`, or twice in `target`, raises `ValueError`.

```python
plan_upsert([{"id": 1, "n": "A"}, {"id": 3, "n": "c"}],
            [{"id": 1, "n": "a", "at": 9}, {"id": 2, "n": "b", "at": 9}], ["id"])
# {"insert": [{"id": 3, "n": "c"}], "update": [{"id": 1, "n": "A"}], "unchanged": [], "delete": []}
plan_upsert([{"id": 1, "n": "A", "q": 2}], [{"id": 1, "n": "a", "q": 2}, {"id": 2}], ["id"],
            compare=["q"], delete_missing=True)
# {"insert": [], "update": [], "unchanged": [{"id": 1, "n": "A", "q": 2}], "delete": [{"id": 2}]}
```

## 5. `apply_scd2(history, snapshot, keys, tracked, as_of, close_missing=False)`
Maintains a "slowly changing dimension, type 2" table. Each `history` row has the key fields, the `tracked` fields (a list of names), `"valid_from"` and `"valid_to"`. Dates are `YYYY-MM-DD` strings. A version is **current** when `valid_to` is `None`; there is at most one current version per key. `as_of` is the load date.

For each `snapshot` row:
- A new version is a dict with exactly the key fields, the tracked fields (a tracked field absent from the snapshot row is `None`), `valid_from = as_of` and `valid_to = None`.
- If its key has no current version (never seen, or only closed versions), add a new version.
- If the current version has the same value in every tracked field, nothing changes. Other snapshot fields are ignored.
- If a tracked value differs:
  - current `valid_from` equal to `as_of`: overwrite the tracked fields of that version; no new version;
  - current `valid_from` earlier than `as_of`: set its `valid_to` to `as_of` and add a new version;
  - current `valid_from` later than `as_of`: raise `ValueError`.

If `close_missing` is true, every current version whose key is not in the snapshot gets `valid_to = as_of` (also when its `valid_from` equals `as_of`); if its `valid_from` is later than `as_of`, raise `ValueError`.

Returns the whole new table: the history rows in their original order (updated as above, with any other fields they had preserved), followed by the added versions in snapshot order. A key appearing twice in `snapshot` raises `ValueError`.

```python
apply_scd2([{"id": 1, "city": "Oslo", "valid_from": "2024-01-01", "valid_to": None}],
           [{"id": 1, "city": "Bergen", "junk": 0}], ["id"], ["city"], "2024-03-01")
# [{"id": 1, "city": "Oslo", "valid_from": "2024-01-01", "valid_to": "2024-03-01"},
#  {"id": 1, "city": "Bergen", "valid_from": "2024-03-01", "valid_to": None}]
apply_scd2([{"id": 1, "city": "Oslo", "valid_from": "2024-01-01", "valid_to": None}],
           [{"id": 2, "city": "Rome"}], ["id"], ["city"], "2024-03-01", close_missing=True)
# [{"id": 1, "city": "Oslo", "valid_from": "2024-01-01", "valid_to": "2024-03-01"},
#  {"id": 2, "city": "Rome", "valid_from": "2024-03-01", "valid_to": None}]
```

## 6. `make_batches(rows, max_rows, partition_by=None)`
Splits rows into load batches.

- Rows are grouped by their value in field `partition_by` (a missing field counts as `None`). Groups are ordered by first appearance, and rows keep their input order within a group. If `partition_by` is `None`, all rows form one group whose partition value is `None`.
- Each group is cut into consecutive batches of `max_rows` rows; only its last batch may be smaller.
- Returns a list of dicts `{"partition": value, "batch": n, "rows": [...]}`, where `n` starts at 1 and restarts for each partition.
- No rows gives `[]`. `max_rows` below 1 raises `ValueError`.

```python
make_batches([{"d": "a", "i": 1}, {"d": "b", "i": 2}, {"d": "a", "i": 3}], 1, "d")
# [{"partition": "a", "batch": 1, "rows": [{"d": "a", "i": 1}]},
#  {"partition": "a", "batch": 2, "rows": [{"d": "a", "i": 3}]},
#  {"partition": "b", "batch": 1, "rows": [{"d": "b", "i": 2}]}]
make_batches([{"i": 1}, {"i": 2}, {"i": 3}], 2)
# [{"partition": None, "batch": 1, "rows": [{"i": 1}, {"i": 2}]},
#  {"partition": None, "batch": 2, "rows": [{"i": 3}]}]
```
