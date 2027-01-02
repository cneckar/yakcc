import hashlib
import json
import math
import re


def stratified_split(labels, ratios):
    if len(ratios) != 3 or any(type(r) is not int or r < 0 for r in ratios) or sum(ratios) == 0:
        raise ValueError("invalid ratios")
    total = sum(ratios)
    groups = {}
    for i, label in enumerate(labels):
        groups.setdefault(label, []).append(i)
    out = [[], [], []]
    for members in groups.values():
        n = len(members)
        counts = [n * r // total for r in ratios]
        order = sorted(range(3), key=lambda k: (-(n * ratios[k] % total), k))
        for k in order[:n - sum(counts)]:
            counts[k] += 1
        start = 0
        for k in range(3):
            out[k].extend(members[start:start + counts[k]])
            start += counts[k]
    return dict(zip(("train", "val", "test"), map(sorted, out)))


def fit_scaler(rows):
    if not rows or any(len(r) != len(rows[0]) for r in rows):
        raise ValueError("invalid rows")
    means, stds = [], []
    for column in zip(*rows):
        values = [v for v in column if v is not None]
        mean, std = 0.0, 1.0
        if values:
            if min(values) == max(values):
                mean = float(values[0])
            else:
                mean = sum(values) / len(values)
                std = math.sqrt(sum((v - mean) ** 2 for v in values) / len(values))
        means.append(mean)
        stds.append(std)
    return {"means": means, "stds": stds}


def transform(rows, scaler):
    means, stds = scaler["means"], scaler["stds"]
    if any(len(r) != len(means) for r in rows):
        raise ValueError("wrong row length")
    return [[0.0 if v is None else (v - m) / s for v, m, s in zip(r, means, stds)] for r in rows]


def classification_report(y_true, y_pred):
    if len(y_true) != len(y_pred) or not y_true:
        raise ValueError("invalid input")
    labels = sorted(set(y_true) | set(y_pred))
    index = {label: i for i, label in enumerate(labels)}
    matrix = [[0] * len(labels) for _ in labels]
    for t, p in zip(y_true, y_pred):
        matrix[index[t]][index[p]] += 1
    per_class = {}
    for i, label in enumerate(labels):
        hit = matrix[i][i]
        support = sum(matrix[i])
        predicted = sum(row[i] for row in matrix)
        per_class[label] = {
            "precision": hit / predicted if predicted else 0.0,
            "recall": hit / support if support else 0.0,
            "f1": 2 * hit / (support + predicted),
            "support": support,
        }
    return {
        "labels": labels,
        "confusion": matrix,
        "accuracy": sum(matrix[i][i] for i in range(len(labels))) / len(y_true),
        "per_class": per_class,
        "macro_f1": sum(c["f1"] for c in per_class.values()) / len(labels),
    }


def early_stopping(history, patience, mode="min", min_delta=0.0):
    if not history or patience < 1 or min_delta < 0 or mode not in ("min", "max"):
        raise ValueError("invalid arguments")
    best = best_epoch = stop = None
    wait = 0
    for epoch, value in enumerate(history):
        if not math.isnan(value) and (
            best is None
            or (value < best - min_delta if mode == "min" else value > best + min_delta)
        ):
            best, best_epoch, wait = value, epoch, 0
        else:
            wait += 1
            if wait >= patience:
                stop = epoch
                break
    return {"best_epoch": best_epoch, "best_value": best, "stop_epoch": stop}


def _canonical(value):
    if isinstance(value, dict):
        if any(not isinstance(k, str) for k in value):
            raise TypeError("keys must be strings")
        return {k: _canonical(v) for k, v in value.items() if not k.startswith("_")}
    if isinstance(value, (list, tuple)):
        return [_canonical(v) for v in value]
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite number")
        return int(value) if value.is_integer() else value
    if value is None or isinstance(value, (str, int)):
        return value
    raise TypeError("unsupported type")


def config_fingerprint(config):
    text = json.dumps(_canonical(config), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def next_version(existing, name, bump="patch"):
    if not name or bump not in ("major", "minor", "patch"):
        raise ValueError("invalid arguments")
    num = r"(0|[1-9][0-9]*)"
    pattern = re.compile(re.escape(name) + rf"-v{num}\.{num}\.{num}")
    found = [tuple(map(int, m.groups())) for m in map(pattern.fullmatch, existing) if m]
    if not found:
        return f"{name}-v1.0.0"
    major, minor, patch = max(found)
    if bump == "major":
        major, minor, patch = major + 1, 0, 0
    elif bump == "minor":
        minor, patch = minor + 1, 0
    else:
        patch += 1
    return f"{name}-v{major}.{minor}.{patch}"
