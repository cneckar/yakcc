# Instrument trace processing: calibration, peaks, areas and reporting

Create `src/core.py`, using only the Python standard library (other modules under `src/` are allowed). It must define the seven functions below.

General rules: inputs are lists (or tuples, for pairs) of ordinary finite numbers, and you do not need to check their types. Functions must not modify their arguments. Every "error" below means raising `ValueError`. Floating-point results only need to be accurate to within 1e-9.

## 1. `calibrate(readings, standards, extrapolate=False)`

Converts raw instrument readings into true values using calibration standards. `standards` is a list of `(raw, true)` pairs in any order. Between two neighbouring standards (ordered by raw value) the conversion is linear. A reading equal to a standard's raw value gives that standard's true value. A reading below the smallest or above the largest raw value gives `None` when `extrapolate` is false; when it is true, the line through the two nearest end standards is extended. Returns a list in the same order as `readings` (empty for no readings).

Errors: fewer than two standards, or two standards with the same raw value.

- `calibrate([5, 10, 25], [(20, 200), (0, 0), (10, 50)])` → `[25.0, 50.0, None]`
- `calibrate([25, -2], [(0, 0), (10, 50), (20, 200)], extrapolate=True)` → `[275.0, -10.0]`

## 2. `median_filter(values, window)`

Returns a new list of the same length where each element is the median of a window centred on it. `window` is the full window width. Near either end the window shrinks **symmetrically**: at index `i` of `n` values, the number of neighbours taken on each side is the smallest of `window // 2`, `i` and `n - 1 - i`. So the first and last values are unchanged. Empty input gives `[]`.

Errors: `window` is not a positive odd integer.

- `median_filter([1, 9, 2, 3, 100, 4], 3)` → `[1, 2, 3, 3, 4, 4]`
- `median_filter([5, 1, 4, 2, 3], 5)` → `[5, 4, 3, 3, 3]`

## 3. `subtract_baseline(x, y, regions)`

Fits a straight line (ordinary least squares) to the signal-free parts of a trace and subtracts it from the whole trace. `regions` is a list of `(lo, hi)` intervals on the x axis, both ends included. A point is a baseline point if its x lies in any region; a point lying in several regions counts only once. Returns the list `y[i] - line(x[i])` for all points.

Errors: `x` and `y` differ in length; `x` is not strictly increasing; any region has `lo > hi`; fewer than two baseline points.

- `subtract_baseline([0, 1, 2, 3, 4], [1, 2, 10, 4, 5], [(0, 1), (3, 4)])` → `[0.0, 0.0, 7.0, 0.0, 0.0]`
- `subtract_baseline([0, 1, 2], [5, 8, 5], [(0, 0), (2, 2)])` → `[0.0, 3.0, 0.0]`

## 4. `find_peaks(y, min_height, min_distance=1)`

Returns the indices of peaks, in increasing order.

A candidate peak is a run of one or more equal consecutive values whose immediate neighbour on each side exists and is strictly lower. A run touching either end of the list is therefore never a peak. The index of a candidate is the middle of its run, `(first + last) // 2`. Candidates with a value below `min_height` are discarded (a value equal to it is kept).

The remaining candidates are then thinned: take them from highest to lowest value (equal values: smaller index first) and keep each one only if its index differs by at least `min_distance` from every candidate already kept. Discarded candidates do not block others.

Errors: `min_distance` is less than 1.

- `find_peaks([0, 5, 0, 3, 3, 3, 0, 9], 1)` → `[1, 4]`
- `find_peaks([0, 4, 0, 6, 0, 5, 0], 0, min_distance=3)` → `[3]`

## 5. `integrate(x, y, lo, hi)`

Returns the area, as a float, under the piecewise-linear curve through the points `(x[i], y[i])`, between `lo` and `hi`. The limits may fall between samples, in which case y there is linearly interpolated. Area below zero counts as negative. `lo == hi` gives `0.0`.

Errors: `x` and `y` differ in length; fewer than two points; `x` not strictly increasing; `lo > hi`; `lo` or `hi` outside `[x[0], x[-1]]`.

- `integrate([0, 1, 2], [0, 2, 0], 0, 2)` → `2.0`
- `integrate([0, 2, 4], [0, 4, 4], 1, 3)` → `7.0`

## 6. `combine_measurements(values, sigmas)`

Combines repeated measurements, each with its own standard uncertainty, into an inverse-variance weighted mean (weight `w = 1 / sigma**2`). Returns a dict with exactly these keys:

- `"mean"`: the weighted mean.
- `"chi2_red"`: `sum(w * (value - mean)**2) / (n - 1)`, or `None` when there is only one measurement.
- `"sigma"`: `sqrt(1 / sum(w))`; if `chi2_red` is greater than 1, this is additionally multiplied by `sqrt(chi2_red)`.

Errors: no measurements; lists of different lengths; any sigma that is zero or negative.

- `combine_measurements([10, 12], [1, 1])` → `{"mean": 11.0, "chi2_red": 2.0, "sigma": 1.0}`
- `combine_measurements([5.0], [0.2])` → `{"mean": 5.0, "chi2_red": None, "sigma": 0.2}`

## 7. `format_measurement(value, sigma)`

Returns the string `"<value> ± <sigma>"` (the character `±` with one space on each side), rounded according to the uncertainty.

- `sigma` is shown with 2 significant figures if its first significant digit (before any rounding) is 1, and with 1 significant figure otherwise.
- This fixes a decimal place, taken from the unrounded `sigma`. Both `sigma` and `value` are rounded to that place. The place does not change if rounding `sigma` carries it up to the next power of ten.
- Ties round away from zero, judged on the decimal digits that `str()` shows for the number (so `2.675` to two places is `2.68`).
- If the place is after the decimal point, both numbers show exactly that many decimals, keeping trailing zeros. If it is the units, tens, hundreds, etc., both are shown as integers with no decimal point. Scientific notation is never used in the output.
- A value that rounds to zero has no minus sign.

Errors: `sigma` is zero or negative.

- `format_measurement(3.14159, 0.0234)` → `"3.14 ± 0.02"`
- `format_measurement(1234.5, 123)` → `"1230 ± 120"`
- `format_measurement(7.0, 0.96)` → `"7.0 ± 1.0"`
