import datetime
import re


def _need(keys):
    if not keys:
        raise ValueError("empty keys")


def _key(row, keys):
    if any(row.get(k) is None for k in keys):
        raise ValueError("bad key")
    return tuple(row[k] for k in keys)


def _index(rows, keys):
    out = {}
    for r in rows:
        k = _key(r, keys)
        if k in out:
            raise ValueError("duplicate key")
        out[k] = r
    return out


def select_incremental(rows, field, watermark, lookback=0):
    if lookback < 0:
        raise ValueError("lookback")
    sel = [r for r in rows if r.get(field) is not None
           and (watermark is None or r[field] > watermark - lookback)]
    sel.sort(key=lambda r: r[field])
    if sel:
        top = sel[-1][field]
        watermark = top if watermark is None else max(watermark, top)
    return sel, watermark


def _convert(v, kind):
    if isinstance(v, str):
        v = v.strip()
    if kind == "str" and isinstance(v, str):
        return v
    if kind == "int":
        if type(v) is int or isinstance(v, str) and re.fullmatch(r"[+-]?[0-9]+", v):
            return int(v)
    if kind == "bool":
        if isinstance(v, bool):
            return v
        if type(v) is int and v in (0, 1):
            return bool(v)
        if isinstance(v, str) and v.lower() in ("true", "false", "yes", "no", "1", "0"):
            return v.lower() in ("true", "yes", "1")
    if kind == "date" and isinstance(v, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", v):
        datetime.date.fromisoformat(v)
        return v
    raise ValueError("invalid")


def coerce_row(row, schema):
    if any(s["type"] not in ("str", "int", "bool", "date") for s in schema.values()):
        raise ValueError("unknown type")
    clean, errors = {}, []
    for name, spec in schema.items():
        v = row.get(spec.get("source", name))
        if v is None or isinstance(v, str) and not v.strip():
            if "default" in spec:
                clean[name] = spec["default"]
            elif spec.get("required"):
                errors.append((name, "missing"))
            else:
                clean[name] = None
            continue
        try:
            clean[name] = _convert(v, spec["type"])
        except ValueError:
            errors.append((name, "invalid"))
    return (None if errors else clean), errors


def _rank(row, field):
    v = row.get(field)
    return (0,) if v is None else (1, v)


def dedupe_latest(rows, keys, order_by):
    _need(keys)
    best = {}
    for r in rows:
        k = _key(r, keys)
        if k not in best or _rank(r, order_by) >= _rank(best[k], order_by):
            best[k] = r
    return list(best.values())


def plan_upsert(source, target, keys, compare=None, delete_missing=False):
    _need(keys)
    src, tgt = _index(source, keys), _index(target, keys)
    out = {"insert": [], "update": [], "unchanged": [], "delete": []}
    for k, r in src.items():
        if k not in tgt:
            out["insert"].append(r)
            continue
        fields = compare if compare is not None else [f for f in r if f not in keys]
        changed = any(r.get(f) != tgt[k].get(f) for f in fields)
        out["update" if changed else "unchanged"].append(r)
    if delete_missing:
        out["delete"] = [r for k, r in tgt.items() if k not in src]
    return out


def apply_scd2(history, snapshot, keys, tracked, as_of, close_missing=False):
    _need(keys)
    table = [dict(r) for r in history]
    current = {}
    for r in table:
        k = _key(r, keys)
        if r["valid_to"] is None:
            current[k] = r
    snap = _index(snapshot, keys)
    added = []
    for k, row in snap.items():
        cur = current.get(k)
        values = {f: row.get(f) for f in tracked}
        if cur is not None:
            if all(cur.get(f) == values[f] for f in tracked):
                continue
            if cur["valid_from"] > as_of:
                raise ValueError("out of order")
            if cur["valid_from"] == as_of:
                cur.update(values)
                continue
            cur["valid_to"] = as_of
        added.append({**{f: row[f] for f in keys}, **values,
                      "valid_from": as_of, "valid_to": None})
    if close_missing:
        for k, cur in current.items():
            if k not in snap:
                if cur["valid_from"] > as_of:
                    raise ValueError("out of order")
                cur["valid_to"] = as_of
    return table + added


def make_batches(rows, max_rows, partition_by=None):
    if max_rows < 1:
        raise ValueError("max_rows")
    groups = {}
    for r in rows:
        value = None if partition_by is None else r.get(partition_by)
        groups.setdefault(value, []).append(r)
    return [{"partition": p, "batch": n + 1, "rows": g[i:i + max_rows]}
            for p, g in groups.items()
            for n, i in enumerate(range(0, len(g), max_rows))]
