import re
from datetime import timedelta


def execution_order(tasks):
    if any(d not in tasks for deps in tasks.values() for d in deps):
        raise ValueError("unknown dependency")
    order, done = [], set()
    while len(order) < len(tasks):
        ready = [t for t in tasks if t not in done and set(tasks[t]) <= done]
        if not ready:
            raise ValueError("cycle")
        order.append(min(ready))
        done.add(order[-1])
    return order


def resolve_states(tasks, results):
    order = execution_order(tasks)
    if any(n not in tasks or r not in ("success", "failed") for n, r in results.items()):
        raise ValueError("bad result")
    states = {}
    for t in order:
        up = [states[d] for d in tasks[t]]
        if t in results:
            states[t] = results[t]
        elif any(s in ("failed", "upstream_failed") for s in up):
            states[t] = "upstream_failed"
        else:
            states[t] = "ready" if all(s == "success" for s in up) else "waiting"
    return states


def due_runs(start, interval_minutes, last_run, now, max_runs=None):
    if interval_minutes <= 0 or (max_runs is not None and max_runs < 1):
        raise ValueError("bad argument")
    out, t = [], start
    while t <= now:
        if last_run is None or t > last_run:
            out.append(t)
        t += timedelta(minutes=interval_minutes)
    return out if max_runs is None else out[-max_runs:]


def retry_delay(attempt, max_retries, base_seconds, max_seconds):
    if attempt < 1:
        raise ValueError("attempt")
    if attempt > max_retries:
        return None
    return min(base_seconds * 2 ** (attempt - 1), max_seconds)


def extract_incremental(rows, column, watermark):
    picked = [r for r in rows if r.get(column) is not None
              and (watermark is None or r[column] > watermark)]
    picked.sort(key=lambda r: r[column])
    return picked, picked[-1][column] if picked else watermark


def _convert(value, kind):
    if kind == "str":
        return value.strip() if isinstance(value, str) else str(value)
    if kind == "int":
        if type(value) is int:
            return value
        if isinstance(value, str) and re.fullmatch(r"[+-]?[0-9]+", value.strip()):
            return int(value.strip())
    else:
        if isinstance(value, bool):
            return value
        if type(value) is int and value in (0, 1):
            return value == 1
        if isinstance(value, str):
            s = value.strip().lower()
            if s in ("true", "yes", "1"):
                return True
            if s in ("false", "no", "0"):
                return False
    raise ValueError(value)


def transform_rows(rows, mapping):
    if any(s["type"] not in ("int", "str", "bool") for s in mapping.values()):
        raise ValueError("unknown type")
    good, rejected = [], []
    for row in rows:
        out, errors = {}, []
        for name, spec in mapping.items():
            value = row.get(spec["source"])
            if value is None or (isinstance(value, str) and not value.strip()):
                if spec.get("required", False):
                    errors.append(name)
                else:
                    out[name] = spec.get("default")
                continue
            try:
                out[name] = _convert(value, spec["type"])
            except ValueError:
                errors.append(name)
        if errors:
            rejected.append({"row": row, "errors": errors})
        else:
            good.append(out)
    return good, rejected


def merge_rows(target, incoming, key_columns):
    if not key_columns:
        raise ValueError("no keys")

    def key(row):
        values = tuple(row.get(c) for c in key_columns)
        if any(v is None for v in values):
            raise ValueError("missing key")
        return values

    merged = {}
    for row in target:
        k = key(row)
        if k in merged:
            raise ValueError("duplicate key")
        merged[k] = dict(row)
    latest = {key(r): r for r in incoming}
    counts = {"inserted": 0, "updated": 0, "unchanged": 0}
    for k, row in latest.items():
        if k in merged:
            new = {**merged[k], **row}
            counts["unchanged" if new == merged[k] else "updated"] += 1
        else:
            new = dict(row)
            counts["inserted"] += 1
        merged[k] = new
    return {"rows": list(merged.values()), **counts}
