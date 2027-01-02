import math


def parse_table(text, delimiter=","):
    rows = [l for l in text.splitlines() if l.strip() and not l.strip().startswith("#")]
    if not rows:
        raise ValueError("no header")
    names = [f.strip() for f in rows[0].split(delimiter)]
    if "" in names or len(set(names)) != len(names):
        raise ValueError("bad header")
    data = {n: [] for n in names}
    for line in rows[1:]:
        fields = [f.strip() for f in line.split(delimiter)]
        if len(fields) != len(names):
            raise ValueError("field count")
        for name, f in zip(names, fields):
            v = float(f) if f else None
            data[name].append(v if v is not None and math.isfinite(v) else None)
    return {"columns": names, "data": data}


def _present(values):
    return [v for v in values if v is not None]


def _quantile(s, p):
    pos = p * (len(s) - 1)
    i = int(pos)
    j = min(i + 1, len(s) - 1)
    return s[i] + (s[j] - s[i]) * (pos - i)


def describe(values):
    s = sorted(_present(values))
    n = len(s)
    out = {"n": n, "missing": len(values) - n, "mean": None, "median": None,
           "std": None, "min": None, "max": None}
    if n:
        mean = math.fsum(s) / n
        out.update(mean=mean, median=_quantile(s, 0.5), min=s[0], max=s[-1])
        if n > 1:
            out["std"] = math.sqrt(math.fsum((v - mean) ** 2 for v in s) / (n - 1))
    return out


def flag_outliers(values, k=1.5):
    if k < 0:
        raise ValueError("k")
    s = sorted(_present(values))
    if len(s) < 4:
        return [False] * len(values)
    q1, q3 = _quantile(s, 0.25), _quantile(s, 0.75)
    lo, hi = q1 - k * (q3 - q1), q3 + k * (q3 - q1)
    return [v is not None and (v < lo or v > hi) for v in values]


def linear_fit(x, y, sigma=None):
    if len(x) != len(y) or (sigma is not None and len(sigma) != len(x)):
        raise ValueError("length")
    sig = [1] * len(x) if sigma is None else sigma
    pts = [p for p in zip(x, y, sig) if None not in p]
    if any(s <= 0 for _, _, s in pts):
        raise ValueError("sigma")
    if len(pts) < 2 or len({p[0] for p in pts}) < 2:
        raise ValueError("points")
    n = len(pts)
    if len({p[1] for p in pts}) == 1:
        return {"slope": 0.0, "intercept": float(pts[0][1]), "r_squared": 1.0, "n": n}
    w = [1 / s ** 2 for _, _, s in pts]
    sw = sum(w)
    mx = sum(wi * p[0] for wi, p in zip(w, pts)) / sw
    my = sum(wi * p[1] for wi, p in zip(w, pts)) / sw
    slope = (sum(wi * (p[0] - mx) * (p[1] - my) for wi, p in zip(w, pts))
             / sum(wi * (p[0] - mx) ** 2 for wi, p in zip(w, pts)))
    icpt = my - slope * mx
    res = sum(wi * (p[1] - slope * p[0] - icpt) ** 2 for wi, p in zip(w, pts))
    tot = sum(wi * (p[1] - my) ** 2 for wi, p in zip(w, pts))
    return {"slope": slope, "intercept": icpt, "r_squared": 1 - res / tot, "n": n}


def moving_average(values, window):
    if not isinstance(window, int) or window < 1 or window % 2 == 0:
        raise ValueError("window")
    h = window // 2
    out = []
    for i in range(len(values)):
        s = _present(values[max(0, i - h):i + h + 1])
        out.append(sum(s) / len(s) if s else None)
    return out


def histogram(values, bins, low=None, high=None):
    if bins < 1:
        raise ValueError("bins")
    s = _present(values)
    if (low is None or high is None) and not s:
        raise ValueError("no values")
    low = min(s) if low is None else low
    high = max(s) if high is None else high
    if low > high:
        raise ValueError("range")
    if low == high:
        low, high = low - 0.5, high + 0.5
    edges = [low + i * (high - low) / bins for i in range(bins)] + [high]
    counts = [0] * bins
    for v in s:
        if low <= v <= high:
            counts[max(i for i in range(bins) if edges[i] <= v)] += 1
    return edges, counts


def _snap(q):
    return round(q) if abs(q - round(q)) <= 1e-9 else q


def nice_ticks(low, high, max_ticks=6):
    if low >= high or max_ticks < 3:
        raise ValueError("range")
    k = math.floor(math.log10((high - low) / max_ticks)) - 1
    while True:
        for m in (1, 2, 5):
            step = m * 10.0 ** k
            a = math.floor(_snap(low / step))
            b = math.ceil(_snap(high / step))
            if b - a + 1 <= max_ticks:
                return [round(i * step, 10) for i in range(a, b + 1)]
        k += 1


def format_measurement(value, uncertainty):
    if uncertainty <= 0:
        raise ValueError("uncertainty")
    places = 1 - math.floor(math.log10(uncertainty))
    u = round(uncertainty, places)
    places = 1 - math.floor(math.log10(u))
    d = max(places, 0)
    parts = []
    for x in (round(value, places), u):
        text = f"{x:.{d}f}"
        if float(text) == 0:
            text = text.lstrip("-")
        parts.append(text)
    return " ± ".join(parts)
