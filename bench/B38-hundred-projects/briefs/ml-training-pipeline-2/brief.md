# Training run control: schedules, stopping, checkpoints, thresholds and versions

Create `src/core.py` containing the six functions below (you may add other modules under `src/`). Use only the Python standard library. The functions are pure: no files, network, clock or randomness. They must not modify their arguments.

Computed floating-point results are compared with a tolerance of 1e-9. Only the error conditions listed need to be handled; other arguments have the stated types.

## 1. `learning_rate(step, base_lr, warmup_steps, total_steps, min_lr=0.0) -> float`

The learning rate at a zero-based training step: linear warmup, then linear decay.

- If `step < warmup_steps`: `base_lr * (step + 1) / warmup_steps`.
- Else if `step < total_steps`: interpolate linearly from `base_lr` (at `step == warmup_steps`) towards `min_lr` (reached at `step == total_steps`).
- Else: `min_lr`.
- `warmup_steps` may be 0 (no warmup).
- Raise `ValueError` if `step < 0`, `warmup_steps < 0`, `total_steps <= 0`, `warmup_steps >= total_steps`, `min_lr < 0` or `min_lr > base_lr`.

Examples:
- `learning_rate(0, 1.0, 4, 14, 0.2)` → `0.25`
- `learning_rate(9, 1.0, 4, 14, 0.2)` → `0.6`

## 2. `early_stopping(values, patience, mode="min", min_delta=0.0) -> dict`

`values` is a list of floats, one validation metric per epoch (epochs numbered from 0). Returns `{"best_epoch": ..., "stop_epoch": ...}`.

- `mode` is `"min"` (lower is better) or `"max"` (higher is better).
- An epoch is an improvement if its value is better than the current best by **strictly more** than `min_delta`. The first value that is not NaN is always an improvement. A NaN is never an improvement.
- The best value and `best_epoch` change only on an improvement.
- Each improvement resets a counter of bad epochs to 0; every other epoch adds 1. At the first epoch where the counter reaches `patience`, that epoch is `stop_epoch` and all later values are ignored.
- If training never stops, `stop_epoch` is `None`. If no epoch considered was an improvement, `best_epoch` is `None`.
- Raise `ValueError` if `patience < 1`, `min_delta < 0` or `mode` is anything else.

Examples:
- `early_stopping([1.0, 0.8, 0.9, 0.8, 0.5], 2)` → `{"best_epoch": 1, "stop_epoch": 3}`
- `early_stopping([0.5, 0.7, 0.6], 3, "max")` → `{"best_epoch": 1, "stop_epoch": None}`

## 3. `checkpoints_to_delete(checkpoints, keep_last, keep_best, mode="min") -> list[int]`

`checkpoints` is a list, in any order, of dicts `{"step": int, "metric": float or None}`. Returns the steps of the checkpoints to delete, in ascending order.

A checkpoint is kept if **either**:
- it is among the `keep_last` highest steps, or
- it is among the `keep_best` best metrics (`mode` as above). Checkpoints whose metric is `None` are never chosen by this rule. Between equal metrics, the higher step ranks better.

The two rules are applied independently over the whole list, so one checkpoint may satisfy both; this does not free a slot for another. A count of 0 keeps nothing by that rule, and a count larger than the list keeps everything eligible.

Raise `ValueError` if either count is negative, `mode` is invalid, or two checkpoints have the same step.

Examples, with `c = [{"step": 30, "metric": 0.4}, {"step": 10, "metric": 0.2}, {"step": 20, "metric": 0.9}, {"step": 40, "metric": None}]`:
- `checkpoints_to_delete(c, 1, 1)` → `[20, 30]`
- `checkpoints_to_delete(c, 1, 1, "max")` → `[10, 30]`

## 4. `best_threshold(labels, scores) -> dict`

Chooses the decision threshold for a binary classifier. `labels` is a list of 0/1 integers and `scores` a list of floats of the same length.

- A sample is predicted positive when `score >= threshold`.
- The candidate thresholds are the distinct values in `scores`.
- F1 is `2·TP / (2·TP + FP + FN)`.
- Return `{"threshold": t, "f1": f}` for the candidate with the highest F1. If several tie, choose the highest threshold.
- Raise `ValueError` if the lists differ in length or are empty, a label is not 0 or 1, or there is no positive label.

Examples:
- `best_threshold([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8])` → `{"threshold": 0.35, "f1": 0.8}`
- `best_threshold([0, 1], [0.5, 0.5])` → `{"threshold": 0.5, "f1": 0.6666666666666666}`

## 5. `config_fingerprint(config, ignore=()) -> str`

A stable identifier for a training configuration, used to name its artifacts.

1. Remove the **top-level** keys of `config` listed in `ignore` (a collection of strings; names that are not present have no effect). Nested keys with the same name stay.
2. Serialise what remains as compact JSON: no whitespace between tokens (separators are `,` and `:`), object keys sorted at every level, non-ASCII characters written as themselves (not `\u` escapes). Tuples are written as arrays. A float with an integer value is written as an integer (`10.0` → `10`); other floats use Python's `repr`. Booleans are `true`/`false` and `None` is `null`.
3. Return the first 12 hexadecimal characters (lowercase) of the SHA-256 of the UTF-8 bytes of that text.

Allowed values are `None`, `bool`, `int`, `float`, `str`, `list`, `tuple` and `dict` with string keys, nested to any depth. Raise `TypeError` if `config` is not a dict, or if a value that is not removed has another type or contains a non-string key. Raise `ValueError` for a NaN or infinite float that is not removed.

Examples:
- `config_fingerprint({})` → `"44136fa355b3"` (text `{}`)
- `config_fingerprint({"lr": 0.1, "epochs": 10.0})` → `"1a7ac2b45d80"` (text `{"epochs":10,"lr":0.1}`)
- `config_fingerprint({"model": "mlp", "layers": (64, 32), "seed": 7}, ["seed"])` → `"59af0d2437b8"` (text `{"layers":[64,32],"model":"mlp"}`)

## 6. `next_version(existing, bump="patch") -> str`

Given a list of existing artifact version names, returns the next one.

- A valid name is exactly `vMAJOR.MINOR.PATCH`, each part a non-negative decimal integer without leading zeros (`0` itself is allowed). All other strings, including ones with suffixes, are ignored.
- The latest version is the greatest by numeric comparison of (major, minor, patch).
- `"major"` increments major and zeroes the rest; `"minor"` increments minor and zeroes patch; `"patch"` increments patch.
- If there is no valid version, return `"v1.0.0"` whatever the bump.
- Raise `ValueError` if `bump` is not one of those three.

Examples:
- `next_version(["v1.2.3", "v1.10.0", "v1.9.9"])` → `"v1.10.1"`
- `next_version(["v1.2.3"], "major")` → `"v2.0.0"`
