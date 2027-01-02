# Core logic for a model training and evaluation pipeline

Create `src/core.py` (you may add other modules under `src/`). Use only the Python standard library. The code is pure logic: it takes values and returns values, with no file, network, clock or random access, and it must not modify its arguments.

`src/core.py` must export the functions below. Where a function returns a float, results are compared with a small tolerance, so no rounding is wanted. In the examples, long decimals are written as fractions.

## 1. `stratified_split(labels, ratios)`

Splits a dataset into train, validation and test sets, keeping class proportions.

- `labels` is a list of strings, one per sample.
- `ratios` is a tuple or list of exactly three non-negative integer weights (train, val, test) with a positive sum. Anything else (wrong length, a non-integer, a negative number, all zeros) raises `ValueError`.
- Returns `{"train": [...], "val": [...], "test": [...]}`, each a list of sample indices in ascending order. Every index appears exactly once.
- Each class is split on its own. For a class with `n` samples and weights summing to `W`, each split first gets the whole-number part of `n * weight / W`. The samples still unassigned are given one each to the splits with the largest fractional parts; ties go to train, then val, then test.
- Within a class, samples are taken in their original order: the first ones go to train, the next to val, the rest to test. There is no shuffling.
- An empty `labels` list gives three empty lists.

Examples:

```
stratified_split(["a","b","a","b","a","b","a","b"], (2,1,1))
  -> {"train": [0,1,2,3], "val": [4,5], "test": [6,7]}
stratified_split(["x","x","x"], (1,1,0))
  -> {"train": [0,1], "val": [2], "test": []}
```

## 2. `fit_scaler(rows)` and `transform(rows, scaler)`

Standardises numeric features and fills in missing values. `rows` is a list of equal-length lists of numbers or `None` (missing).

`fit_scaler` returns `{"means": [...], "stds": [...]}`, one float per column.

- The mean and the population standard deviation (divide by the count) are computed over the non-missing values of the column.
- If all non-missing values of a column are equal (including when there is only one), its mean is that value and its std is exactly `1.0`.
- If a column has no non-missing values, its mean is `0.0` and its std `1.0`.
- An empty `rows` list, or rows of differing lengths, raises `ValueError`.

`transform` returns new rows where each value is `(value - mean) / std`, and each missing value becomes `0.0`.

- A row whose length differs from the number of columns in the scaler raises `ValueError`.
- An empty `rows` list returns `[]`.

Examples:

```
fit_scaler([[1,5,None], [None,5,None], [3,5,None]])
  -> {"means": [2.0,5.0,0.0], "stds": [1.0,1.0,1.0]}
fit_scaler([[0], [4]])
  -> {"means": [2.0], "stds": [2.0]}
transform([[6,None], [None,0]], {"means": [2.0,10.0], "stds": [2.0,5.0]})
  -> [[2.0,0.0], [0.0,-2.0]]
transform([[4]], {"means": [2.0], "stds": [2.0]})
  -> [[1.0]]
```

## 3. `classification_report(y_true, y_pred)`

Evaluates predictions. Both arguments are lists of string labels. Lists of different lengths, or empty lists, raise `ValueError`.

Returns a dict with exactly these keys:

- `"labels"`: every label appearing in either list, sorted ascending.
- `"confusion"`: a list of lists of counts; rows are true labels and columns are predicted labels, both in `labels` order.
- `"accuracy"`: fraction of positions where the two agree.
- `"per_class"`: a dict from each label to `{"precision", "recall", "f1", "support"}`. Support is the number of true occurrences. F1 is the harmonic mean of precision and recall. Any of the three scores whose denominator would be zero is `0.0`.
- `"macro_f1"`: the unweighted mean of F1 over all labels in `labels`.

Examples:

```
classification_report(["b","a","a","a"], ["b","a","b","c"])
  -> {"labels": ["a","b","c"],
      "confusion": [[1,1,1], [0,1,0], [0,0,0]],
      "accuracy": 0.5,
      "per_class": {
        "a": {"precision": 1.0, "recall": 1/3, "f1": 0.5, "support": 3},
        "b": {"precision": 0.5, "recall": 1.0, "f1": 2/3, "support": 1},
        "c": {"precision": 0.0, "recall": 0.0, "f1": 0.0, "support": 0}},
      "macro_f1": 7/18}
classification_report(["y","y"], ["y","y"])
  -> {"labels": ["y"], "confusion": [[2]], "accuracy": 1.0,
      "per_class": {"y": {"precision": 1.0, "recall": 1.0, "f1": 1.0, "support": 2}},
      "macro_f1": 1.0}
```

## 4. `early_stopping(history, patience, mode="min", min_delta=0.0)`

Replays a list of per-epoch validation scores and decides where training should have stopped. Epochs are numbered from 0.

- `mode` is `"min"` (lower is better) or `"max"` (higher is better).
- A value is an improvement if it beats the best so far by strictly more than `min_delta`: `value < best - min_delta` for min, `value > best + min_delta` for max. The first value that is not NaN is always an improvement. NaN is never an improvement.
- Each improvement resets a counter to zero; every other epoch adds one (including NaN epochs before any number has been seen). When the counter reaches `patience`, training stops at that epoch and later values are ignored.
- Returns `{"best_epoch", "best_value", "stop_epoch"}`. `best_value` is the value at the last improvement. `stop_epoch` is `None` if the counter never reached `patience`. If there was no improvement at all, `best_epoch` and `best_value` are `None`.
- Raises `ValueError` if `history` is empty, `patience` is less than 1, `min_delta` is negative, or `mode` is anything else.

Examples:

```
early_stopping([5,4,4,4.5,1], 2)
  -> {"best_epoch": 1, "best_value": 4, "stop_epoch": 3}
early_stopping([1.0,1.5,2.0], 5, "max", 0.5)
  -> {"best_epoch": 2, "best_value": 2.0, "stop_epoch": None}
```

## 5. `config_fingerprint(config)`

Gives a training configuration (a dict) a stable short identifier: the first 12 lowercase hex characters of the SHA-256 of the UTF-8 bytes of its canonical JSON text.

Canonical JSON text:

- No whitespace between tokens; object keys sorted ascending at every level.
- Non-ASCII characters are written as themselves, not as `\u` escapes.
- Keys starting with `_` are left out, at every level (including dicts inside lists).
- A float with a whole-number value is written as an integer (`3.0` as `3`). Other floats are written in their shortest round-trip form (`0.1` as `0.1`).
- Tuples are written like lists. `True`, `False` and `None` are written as `true`, `false` and `null`.

Allowed values are dicts with string keys, lists, tuples, strings, integers, floats, booleans and `None`. A NaN or infinite float raises `ValueError`. A non-string key or a value of any other type raises `TypeError`.

Examples:

```
config_fingerprint({"lr": 0.1, "epochs": 10})
  -> "1a7ac2b45d80"          # text: {"epochs":10,"lr":0.1}
config_fingerprint({"model": "tree", "depth": 3.0, "_run": "a"})
  -> "7b908e515e1f"          # text: {"depth":3,"model":"tree"}
```

## 6. `next_version(existing, name, bump="patch")`

Picks the name for the next saved model artifact. `existing` is a list of artifact names, in any order. Returns a string `"<name>-vMAJOR.MINOR.PATCH"`.

- Only entries that consist of exactly `name` (taken literally), then `-v`, then three dot-separated numbers count. Each number is ASCII digits with no leading zero (`0` itself is fine). All other entries are ignored.
- The highest version is found by comparing major, then minor, then patch, numerically.
- `bump` is `"major"`, `"minor"` or `"patch"`. The chosen part goes up by one and the parts after it reset to zero.
- If no entry counts, the result is `<name>-v1.0.0` whatever the bump.
- An empty `name` or any other `bump` raises `ValueError`, even if there are no entries.

Examples:

```
next_version(["m-v1.9.0", "m-v1.10.2", "other-v9.0.0"], "m")
  -> "m-v1.10.3"
next_version(["m-v1.10.2"], "m", "major")
  -> "m-v2.0.0"
next_version([], "m", "minor")
  -> "m-v1.0.0"
```
