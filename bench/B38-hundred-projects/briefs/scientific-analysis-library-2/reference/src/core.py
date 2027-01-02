import math
from decimal import Decimal, ROUND_HALF_UP, localcontext
from statistics import median


def _increasing(x):
    if any(b <= a for a, b in zip(x, x[1:])):
        raise ValueError("x must be strictly increasing")


def calibrate(readings, standards, extrapolate=False):
    pts = sorted(standards)
    if len(pts) < 2 or any(a[0] == b[0] for a, b in zip(pts, pts[1:])):
        raise ValueError("bad standards")
    out = []
    for r in readings:
        if not extrapolate and not pts[0][0] <= r <= pts[-1][0]:
            out.append(None)
            continue
        i = 0
        while i < len(pts) - 2 and r > pts[i + 1][0]:
            i += 1
        (a, fa), (b, fb) = pts[i], pts[i + 1]
        out.append(fa + (fb - fa) * (r - a) / (b - a))
    return out


def median_filter(values, window):
    if window < 1 or window % 2 != 1:
        raise ValueError("bad window")
    n = len(values)
    out = []
    for i in range(n):
        h = min(window // 2, i, n - 1 - i)
        out.append(median(values[i - h:i + h + 1]))
    return out


def subtract_baseline(x, y, regions):
    if len(x) != len(y) or any(lo > hi for lo, hi in regions):
        raise ValueError("bad input")
    _increasing(x)
    pts = [(a, b) for a, b in zip(x, y) if any(lo <= a <= hi for lo, hi in regions)]
    if len(pts) < 2:
        raise ValueError("too few baseline points")
    mx = sum(p[0] for p in pts) / len(pts)
    my = sum(p[1] for p in pts) / len(pts)
    slope = sum((a - mx) * (b - my) for a, b in pts) / sum((a - mx) ** 2 for a, _ in pts)
    return [b - (my + slope * (a - mx)) for a, b in zip(x, y)]


def find_peaks(y, min_height, min_distance=1):
    if min_distance < 1:
        raise ValueError("bad distance")
    cands = []
    i, n = 0, len(y)
    while i < n:
        j = i
        while j + 1 < n and y[j + 1] == y[i]:
            j += 1
        if i > 0 and j < n - 1 and y[i - 1] < y[i] > y[j + 1] and y[i] >= min_height:
            cands.append((i + j) // 2)
        i = j + 1
    kept = []
    for c in sorted(cands, key=lambda k: (-y[k], k)):
        if all(abs(c - k) >= min_distance for k in kept):
            kept.append(c)
    return sorted(kept)


def integrate(x, y, lo, hi):
    if len(x) != len(y) or len(x) < 2:
        raise ValueError("bad input")
    _increasing(x)
    if lo > hi or lo < x[0] or hi > x[-1]:
        raise ValueError("bad limits")
    total = 0.0
    for a, b, fa, fb in zip(x, x[1:], y, y[1:]):
        left, right = max(a, lo), min(b, hi)
        if left < right:
            slope = (fb - fa) / (b - a)
            total += (fa + slope * (left - a) + fa + slope * (right - a)) / 2 * (right - left)
    return total


def combine_measurements(values, sigmas):
    if not values or len(values) != len(sigmas) or any(s <= 0 for s in sigmas):
        raise ValueError("bad input")
    w = [1 / s ** 2 for s in sigmas]
    mean = sum(a * v for a, v in zip(w, values)) / sum(w)
    sigma = math.sqrt(1 / sum(w))
    chi = None
    if len(values) > 1:
        chi = sum(a * (v - mean) ** 2 for a, v in zip(w, values)) / (len(values) - 1)
        if chi > 1:
            sigma *= math.sqrt(chi)
    return {"mean": mean, "chi2_red": chi, "sigma": sigma}


def format_measurement(value, sigma):
    if sigma <= 0:
        raise ValueError("bad sigma")
    s = Decimal(str(sigma))
    place = s.adjusted() - (1 if s.as_tuple().digits[0] == 1 else 0)

    def show(d):
        with localcontext() as ctx:
            ctx.prec = 1000
            q = d.quantize(Decimal(1).scaleb(place), rounding=ROUND_HALF_UP)
            if q == 0:
                q = abs(q)
            return format(q, "f")

    return f"{show(Decimal(str(value)))} ± {show(s)}"
