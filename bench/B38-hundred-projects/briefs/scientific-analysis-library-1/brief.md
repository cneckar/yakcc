# Core logic for a scientific data analysis library

Create `src/core.py` containing the functions below. Use only the Python standard library. All functions are pure: they return new values and never modify their arguments.

## General rules

- In a list of measurements, `None` means "missing". All other entries are finite `int` or `float` values.
- "Present values" are the entries that are not `None`.
- Numeric results are not rounded unless a rule says so. Small floating-point differences are acceptable in computed numbers.
- Invalid input, where described, raises `ValueError`. Other kinds of invalid input need not be handled.

## 1. `parse_table(text, delimiter=",")`

Reads the text exported by an instrument. Returns `{"columns": [name, ...], "data": {name: [value, ...], ...}}`, with `columns` in header order.

- Lines that are empty or only whitespace, and lines whose first non-whitespace character is `#`, are skipped wherever they appear. A `#` later in a line has no special meaning.
- The first remaining line is the header. Every other remaining line is a data row.
- Each line is split on `delimiter` (a single character), and each field is then stripped of surrounding whitespace. An empty field at the end of a line still counts as a field, including when the delimiter is a tab. There is no quoting.
- An empty data field becomes `None`. Otherwise it is read as Python's `float()` reads it; a non-finite result (`nan`, `inf`, `-inf`, in any spelling) also becomes `None`.
- A header with no data rows gives an empty list for each column.
- `ValueError`: there is no header line; a column name is empty or repeated; a data row has a different number of fields from the header; a non-empty field is not accepted by `float()`.

Examples:

    parse_table("# run 7\nt, v\n0, 1.5\n\n1, nan\n2,\n")
    -> {"columns": ["t", "v"], "data": {"t": [0.0, 1.0, 2.0], "v": [1.5, None, None]}}

    parse_table("a;b", delimiter=";")
    -> {"columns": ["a", "b"], "data": {"a": [], "b": []}}

## 2. `describe(values)`

Returns a dict with exactly the keys `n`, `missing`, `mean`, `median`, `std`, `min`, `max`.

- `n` is the number of present values and `missing` the number of `None` entries.
- `median` of an even number of values is the mean of the two middle values.
- `std` is the sample standard deviation (divisor `n - 1`). It is `None` when `n` is 1.
- When `n` is 0, all of `mean`, `median`, `std`, `min`, `max` are `None`.

Examples:

    describe([4, 1, None, 3, 2])
    -> {"n": 4, "missing": 1, "mean": 2.5, "median": 2.5, "std": 1.2909944487..., "min": 1, "max": 4}

    describe([None])
    -> {"n": 0, "missing": 1, "mean": None, "median": None, "std": None, "min": None, "max": None}

## 3. `flag_outliers(values, k=1.5)`

Returns a list of booleans, one per entry of `values`, that is `True` for outliers by the interquartile-range rule.

- The quantile `p` of the `m` present values, sorted ascending and indexed from 0, is found at position `p * (m - 1)`, interpolating linearly between the two neighbouring values when the position is not a whole number. Q1 uses `p = 0.25`, Q3 uses `p = 0.75`, and IQR = Q3 - Q1.
- A value is an outlier if it is strictly below `Q1 - k * IQR` or strictly above `Q3 + k * IQR`.
- `None` entries are never outliers.
- With fewer than 4 present values, nothing is an outlier.
- `ValueError`: `k` is negative.

Examples:

    flag_outliers([10, 11, None, 12, 13, 100])
    -> [False, False, False, False, False, True]

    flag_outliers([1, 2, 3, 4, 7])          # Q1 = 2, Q3 = 4, upper limit 7
    -> [False, False, False, False, False]

## 4. `linear_fit(x, y, sigma=None)`

Least-squares straight line `y = slope * x + intercept`. Returns a dict with exactly the keys `slope`, `intercept`, `r_squared`, `n`.

- `sigma`, if given, holds the uncertainty of each `y`. Each point then has weight `1 / sigma**2`; without `sigma` all weights are 1.
- A point is left out if its `x`, `y` or (when `sigma` is given) `sigma` is `None`. `n` is the number of points used.
- `r_squared` is `1 - SS_res / SS_tot`, where `SS_res` is the weighted sum of squared residuals and `SS_tot` is the weighted sum of squared differences between `y` and the weighted mean of `y`.
- If all used `y` values are equal, `r_squared` is `1.0`.
- `ValueError`: the lists (including `sigma`) differ in length; a used point has `sigma <= 0`; fewer than 2 points are used; all used `x` values are equal.

Examples:

    linear_fit([0, 1, 2, None], [1, 3, 5, 9])
    -> {"slope": 2.0, "intercept": 1.0, "r_squared": 1.0, "n": 3}

    linear_fit([0, 1, 2], [0, 1, 1])
    -> {"slope": 0.5, "intercept": 0.1666666..., "r_squared": 0.75, "n": 3}

## 5. `moving_average(values, window)`

Centred moving average. Returns a list of the same length as `values`.

- Entry `i` is the mean of the present values at indices `i - window//2` to `i + window//2` inclusive. Indices outside the list are ignored, so the window is shorter at the ends.
- This applies also where `values[i]` is `None`. If the window holds no present value, the result there is `None`.
- `ValueError`: `window` is not a positive odd integer.

Examples:

    moving_average([1, 2, 3, 4, 5], 3)
    -> [1.5, 2.0, 3.0, 4.0, 4.5]

    moving_average([2, None, 4, None, None, None], 3)
    -> [2.0, 3.0, 4.0, 4.0, None, None]

## 6. `histogram(values, bins, low=None, high=None)`

Returns a tuple `(edges, counts)`: a list of `bins + 1` edges and a list of `bins` integer counts.

- `None` entries are ignored.
- `low` and `high` each default to the minimum and maximum of the present values.
- If `low` equals `high` after applying the defaults, use `low - 0.5` and `high + 0.5` instead.
- Edge `i` is `low + i * (high - low) / bins`, and the last edge is `high`.
- Each bin includes its left edge and excludes its right edge, except the last bin, which includes both.
- Values below `low` or above `high` are not counted.
- `ValueError`: `bins` is less than 1; `low` or `high` has to be defaulted and there are no present values; `low` is greater than `high`.

Examples:

    histogram([0, 1, 2, 3, 4], 2)
    -> ([0.0, 2.0, 4.0], [2, 3])

    histogram([5, 5, None], 1)
    -> ([4.5, 5.5], [2])

## 7. `nice_ticks(low, high, max_ticks=6)`

Returns a list of round-numbered axis ticks, ascending, that cover the range `low` to `high`.

- A step is 1, 2 or 5 times a power of ten (the power may be negative).
- For a given step, the ticks are all multiples of the step from `floor(low / step)` times the step to `ceil(high / step)` times the step. If `low / step` or `high / step` is within `1e-9` of a whole number, treat it as that whole number before taking floor or ceil.
- Use the smallest step that gives at most `max_ticks` ticks.
- Each returned tick is rounded to 10 decimal places.
- You may assume that `high - low` is between `1e-6` and `1e9` when `low < high`.
- `ValueError`: `low >= high`, or `max_ticks < 3`.

Examples:

    nice_ticks(0, 97)
    -> [0, 20, 40, 60, 80, 100]

    nice_ticks(0.1, 0.3, 5)
    -> [0.1, 0.15, 0.2, 0.25, 0.3]

## 8. `format_measurement(value, uncertainty)`

Returns the string `"<value> ± <uncertainty>"` (one space on each side of `±`, U+00B1) for labelling results.

- The uncertainty is rounded to 2 significant figures, and the value is rounded to the same decimal place. Rounding is that of Python's `round()`.
- The decimal place is determined by the uncertainty after rounding: `0.0996` becomes `0.10`.
- When that place is after the decimal point, both numbers show exactly that many decimals, keeping trailing zeros. Otherwise both are written as integers.
- Never use scientific notation. A value that rounds to zero has no minus sign.
- `ValueError`: `uncertainty <= 0`.

Examples:

    format_measurement(12.3456, 0.123)
    -> "12.35 ± 0.12"

    format_measurement(12347, 234)
    -> "12350 ± 230"
