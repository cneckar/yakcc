import hashlib
import json
import math
import re


def learning_rate(step, base_lr, warmup_steps, total_steps, min_lr=0.0):
    if step < 0 or warmup_steps < 0 or total_steps <= 0 or warmup_steps >= total_steps:
        raise ValueError("invalid steps")
    if min_lr < 0 or min_lr > base_lr:
        raise ValueError("invalid rates")
    if step < warmup_steps:
        return base_lr * (step + 1) / warmup_steps
    if step >= total_steps:
        return min_lr
    frac = (step - warmup_steps) / (total_steps - warmup_steps)
    return base_lr + (min_lr - base_lr) * frac


def _check_mode(mode):
    if mode not in ("min", "max"):
        raise ValueError("invalid mode")


def early_stopping(values, patience, mode="min", min_delta=0.0):
    _check_mode(mode)
    if patience < 1 or min_delta < 0:
        raise ValueError("invalid argument")
    best = best_epoch = None
    bad = 0
    for epoch, v in enumerate(values):
        if not math.isnan(v) and (
            best is None or (best - v if mode == "min" else v - best) > min_delta
        ):
            best, best_epoch, bad = v, epoch, 0
        else:
            bad += 1
            if bad >= patience:
                return {"best_epoch": best_epoch, "stop_epoch": epoch}
    return {"best_epoch": best_epoch, "stop_epoch": None}


def checkpoints_to_delete(checkpoints, keep_last, keep_best, mode="min"):
    _check_mode(mode)
    if keep_last < 0 or keep_best < 0:
        raise ValueError("negative count")
    steps = [c["step"] for c in checkpoints]
    if len(set(steps)) != len(steps):
        raise ValueError("duplicate step")
    keep = set(sorted(steps, reverse=True)[:keep_last])
    sign = 1 if mode == "min" else -1
    scored = [c for c in checkpoints if c["metric"] is not None]
    scored.sort(key=lambda c: (sign * c["metric"], -c["step"]))
    keep.update(c["step"] for c in scored[:keep_best])
    return sorted(s for s in steps if s not in keep)


def best_threshold(labels, scores):
    if len(labels) != len(scores) or not labels:
        raise ValueError("bad lengths")
    if any(x not in (0, 1) for x in labels) or 1 not in labels:
        raise ValueError("bad labels")
    best = None
    for t in sorted(set(scores), reverse=True):
        tp = sum(1 for y, s in zip(labels, scores) if s >= t and y == 1)
        fp = sum(1 for y, s in zip(labels, scores) if s >= t and y == 0)
        fn = sum(labels) - tp
        f1 = 2 * tp / (2 * tp + fp + fn)
        if best is None or f1 > best["f1"]:
            best = {"threshold": t, "f1": f1}
    return best


def _canon(v):
    if isinstance(v, float):
        if not math.isfinite(v):
            raise ValueError("non-finite")
        return int(v) if v.is_integer() else v
    if v is None or isinstance(v, (str, int)):
        return v
    if isinstance(v, (list, tuple)):
        return [_canon(x) for x in v]
    if isinstance(v, dict):
        if not all(isinstance(k, str) for k in v):
            raise TypeError("non-string key")
        return {k: _canon(x) for k, x in v.items()}
    raise TypeError("unsupported type")


def config_fingerprint(config, ignore=()):
    if not isinstance(config, dict):
        raise TypeError("config must be a dict")
    kept = {k: v for k, v in config.items() if k not in ignore}
    text = json.dumps(_canon(kept), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def next_version(existing, bump="patch"):
    if bump not in ("major", "minor", "patch"):
        raise ValueError("invalid bump")
    num = r"(0|[1-9][0-9]*)"
    pattern = re.compile(r"v%s\.%s\.%s" % (num, num, num))
    found = [tuple(map(int, m.groups())) for m in map(pattern.fullmatch, existing) if m]
    if not found:
        return "v1.0.0"
    a, b, c = max(found)
    if bump == "major":
        return f"v{a + 1}.0.0"
    if bump == "minor":
        return f"v{a}.{b + 1}.0"
    return f"v{a}.{b}.{c + 1}"
