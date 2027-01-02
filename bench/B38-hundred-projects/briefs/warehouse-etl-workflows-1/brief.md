# Core logic for warehouse ETL workflows

Create `src/core.py` (you may add other modules under `src/`). Use only the Python standard library. Define the seven functions below. They are pure: they take values and return values, with no database, files, network, clock or randomness. No function may modify its arguments. Inputs have the stated types unless an error rule says otherwise.

A **task graph** is a dict mapping each task name (a string) to a list of the names of the tasks it depends on. Listing the same dependency twice has no extra effect. A graph is invalid if a dependency is not itself a key of the dict, or if there is a cycle (a task depending on itself counts).

## 1. `execution_order(tasks) -> list`

Returns every task name of the task graph exactly once, each after all of its dependencies. The order is built one task at a time: among the tasks not yet listed whose dependencies are all already listed, take the alphabetically smallest (normal Python string comparison). An empty graph gives `[]`. An invalid graph raises `ValueError`.

- `execution_order({"load": ["transform"], "transform": ["extract"], "extract": []})` → `["extract", "transform", "load"]`
- `execution_order({"c": [], "b": [], "a": ["c"]})` → `["b", "c", "a"]`

## 2. `resolve_states(tasks, results) -> dict`

`tasks` is a task graph; `results` maps the names of finished tasks to `"success"` or `"failed"`. Returns a dict with one state for every task:

- a task that is in `results` keeps that result, whatever happened upstream;
- otherwise it is `"upstream_failed"` if any dependency's state is `"failed"` or `"upstream_failed"` (so this propagates down the graph), even if other dependencies are unfinished;
- otherwise it is `"ready"` if every dependency is `"success"` (including when it has no dependencies);
- otherwise it is `"waiting"`.

Raises `ValueError` for an invalid graph, a name in `results` that is not a task, or a result other than the two allowed strings.

- `resolve_states({"a": [], "b": ["a"], "c": ["b"]}, {"a": "success"})` → `{"a": "success", "b": "ready", "c": "waiting"}`
- `resolve_states({"a": [], "b": ["a"], "c": ["b"]}, {"a": "failed"})` → `{"a": "failed", "b": "upstream_failed", "c": "upstream_failed"}`

## 3. `due_runs(start, interval_minutes, last_run, now, max_runs=None) -> list`

`start` and `now` are naive `datetime.datetime` values; `last_run` is one too, or `None`. The scheduled times are `start`, `start + interval`, `start + 2 × interval`, and so on (never before `start`). Returns, oldest first, the scheduled times that are less than or equal to `now` and, if `last_run` is not `None`, strictly later than `last_run`. `last_run` need not be a scheduled time. If `max_runs` is given, only the most recent `max_runs` of those times are returned (still oldest first). Raises `ValueError` if `interval_minutes <= 0`, or if `max_runs` is given and is less than 1.

With `d(h, m)` meaning `datetime(2024, 1, 1, h, m)`:

- `due_runs(d(0,0), 60, None, d(2,0))` → `[d(0,0), d(1,0), d(2,0)]`
- `due_runs(d(0,0), 30, d(0,45), d(2,10), max_runs=2)` → `[d(1,30), d(2,0)]`

## 4. `retry_delay(attempt, max_retries, base_seconds, max_seconds)`

`attempt` is the number of the attempt that has just failed, starting at 1. All arguments are integers. If `attempt < 1`, raises `ValueError`. If `attempt > max_retries`, returns `None` (no more retries). Otherwise returns the seconds to wait: `base_seconds` after attempt 1, doubling with each further attempt, but never more than `max_seconds`.

- `retry_delay(3, 5, 10, 300)` → `40`
- `retry_delay(4, 3, 10, 300)` → `None`

## 5. `extract_incremental(rows, column, watermark) -> tuple`

`rows` is a list of dicts. Returns `(selected, new_watermark)`. A row is selected if its value in `column` is present, is not `None`, and is strictly greater than `watermark`. If `watermark` is `None`, every row with a non-`None` value is selected. `selected` is a list sorted ascending by that column; rows with equal values keep their input order. `new_watermark` is the largest selected value, or the given `watermark` if nothing is selected.

- `extract_incremental([{"id": 3}, {"id": 1}, {"id": 2}], "id", 1)` → `([{"id": 2}, {"id": 3}], 3)`
- `extract_incremental([{"id": None}, {"x": 1}], "id", 5)` → `([], 5)`

## 6. `transform_rows(rows, mapping) -> tuple`

`mapping` maps each output column name to a spec dict with keys `"source"` (input column name), `"type"` (`"int"`, `"str"` or `"bool"`), and optionally `"required"` (default `False`) and `"default"` (default `None`). Returns `(good, rejected)`, two lists, each preserving input order.

For each output column, take the row's value in the source column. It is **empty** if the column is missing, the value is `None`, or it is a string that is blank after stripping whitespace. An empty value is an error if the column is required (even if it has a default); otherwise the default is used as is, without conversion. A non-empty value is converted:

- `"str"`: a string is stripped of surrounding whitespace; anything else becomes `str(value)`.
- `"int"`: an integer (not a bool) is kept; a string that, after stripping, is an optional `+` or `-` followed by one or more digits `0`–`9` is converted. Everything else (including `"1.5"`, `"1_000"`, floats and bools) is an error.
- `"bool"`: a bool is kept; the integers 1 and 0 become `True` and `False`; strings that, stripped and ignoring case, are `true`, `yes` or `1` become `True`, and `false`, `no` or `0` become `False`. Everything else (including floats) is an error.

A row with no errors adds to `good` a dict with exactly the mapping's output columns. Otherwise it adds to `rejected` the dict `{"row": <the original row>, "errors": [<names of all failing output columns, in mapping order>]}`. An unknown type raises `ValueError`, even if `rows` is empty.

- `transform_rows([{"ID": " 7 ", "nm": " Ann "}], {"id": {"source": "ID", "type": "int", "required": True}, "name": {"source": "nm", "type": "str"}})` → `([{"id": 7, "name": "Ann"}], [])`
- `transform_rows([{"a": "x"}], {"n": {"source": "a", "type": "int"}, "f": {"source": "b", "type": "bool", "default": False}})` → `([], [{"row": {"a": "x"}, "errors": ["n"]}])`

## 7. `merge_rows(target, incoming, key_columns) -> dict`

Upserts the `incoming` rows into the `target` rows (both lists of dicts). A row's key is its values in the list of columns `key_columns`. Returns `{"rows": [...], "inserted": n, "updated": n, "unchanged": n}`.

- If several incoming rows have the same key, only the last of them is used (earlier ones contribute nothing), and it is counted once.
- If the key exists in `target`, the result row is the old row overlaid with the incoming row (columns absent from the incoming row keep their old values; new columns are added). It counts as `updated` if the result differs from the old row, otherwise `unchanged`.
- Otherwise the incoming row is added and counts as `inserted`.
- `rows` holds all target rows (merged where applicable, untouched ones included) in their original order, followed by inserted rows in the order their keys first appear in `incoming`. Untouched target rows are not counted.

Raises `ValueError` if `key_columns` is empty, if any target or incoming row lacks a key column or has `None` in it, or if two target rows have the same key.

- `merge_rows([{"id": 1, "v": "a", "w": 0}], [{"id": 2, "v": "c"}, {"id": 1, "v": "b"}], ["id"])` → `{"rows": [{"id": 1, "v": "b", "w": 0}, {"id": 2, "v": "c"}], "inserted": 1, "updated": 1, "unchanged": 0}`
- `merge_rows([{"id": 1, "v": "a"}], [{"id": 1}], ["id"])` → `{"rows": [{"id": 1, "v": "a"}], "inserted": 0, "updated": 0, "unchanged": 1}`
