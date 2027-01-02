import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


class BriefTest(unittest.TestCase):
    def close(self, got, want):
        self.assertEqual(len(got), len(want))
        for g, w in zip(got, want):
            if w is None:
                self.assertIsNone(g)
            else:
                self.assertAlmostEqual(g, w, places=7)

    def raises(self, fn, *cases):
        for args in cases:
            with self.subTest(args=args), self.assertRaises(ValueError):
                fn(*args)

    def test_parse(self):
        self.assertEqual(
            core.parse_table("# run 7\nt, v\n0, 1.5\n\n  # note\n1, NaN\n2,\n3,-inf\n"),
            {"columns": ["t", "v"], "data": {"t": [0, 1, 2, 3], "v": [1.5, None, None, None]}})
        self.assertEqual(core.parse_table("a\tb\n1\t\n", "\t")["data"], {"a": [1.0], "b": [None]})
        self.assertEqual(core.parse_table("a;b", delimiter=";"),
                         {"columns": ["a", "b"], "data": {"a": [], "b": []}})

    def test_parse_errors(self):
        self.raises(core.parse_table, ("# only\n\n",), ("a,a\n1,2",), ("a,\n1,2",),
                    ("a,b\n1",), ("a\nx",), ("a,b\n1,2 # c",))

    def test_describe(self):
        keys = ("n", "missing", "mean", "median", "std", "min", "max")
        d = core.describe([4, 1, None, 3, 2])
        self.assertEqual(set(d), set(keys))
        self.close([d[k] for k in keys], [4, 1, 2.5, 2.5, 1.2909944487, 1, 4])
        one = core.describe([7])
        self.assertEqual((one["median"], one["std"]), (7, None))
        self.assertEqual(core.describe([None]), {"n": 0, "missing": 1, "mean": None,
                         "median": None, "std": None, "min": None, "max": None})

    def test_outliers(self):
        self.assertEqual(core.flag_outliers([10, 11, None, 12, 13, 100]),
                         [False] * 5 + [True])
        self.assertEqual(core.flag_outliers([1, 2, 3, 4, 7]), [False] * 5)
        # Q1 = 1.75, Q3 = 3.25 (interpolated)
        self.assertEqual(core.flag_outliers([4, 2, 1, 3], k=0), [True, False, True, False])
        self.assertEqual(core.flag_outliers([1, 1, 100, None]), [False] * 4)
        self.raises(core.flag_outliers, ([1, 2, 3, 4], -1))

    def test_fit(self):
        f = core.linear_fit([0, 1, 2, None], [1, 3, 5, 9])
        self.assertEqual(set(f), {"slope", "intercept", "r_squared", "n"})
        self.close([f["slope"], f["intercept"], f["r_squared"], f["n"]], [2, 1, 1, 3])
        f = core.linear_fit([0, 1, 2], [0, 1, 1])
        self.close([f["slope"], f["intercept"], f["r_squared"]], [0.5, 1 / 6, 0.75])
        # weights 1, 1, 0.25; the last point has no sigma
        f = core.linear_fit([0, 1, 2, 3], [0, 1, 1, 50], [1, 1, 2, None])
        self.close([f["slope"], f["intercept"], f["r_squared"], f["n"]],
                   [2 / 3, 1 / 9, 0.8, 3])
        f = core.linear_fit([1, 2, 3], [4, 4, 4])
        self.close([f["slope"], f["intercept"], f["r_squared"]], [0, 4, 1])

    def test_fit_errors(self):
        self.raises(core.linear_fit, ([1, 2], [1]), ([1, 2], [1, 2], [1]),
                    ([1, 2], [1, 2], [1, 0]), ([1, None], [1, 2]), ([3, 3], [1, 2]))

    def test_moving_average(self):
        self.close(core.moving_average([1, 2, 3, 4, 5], 3), [1.5, 2, 3, 4, 4.5])
        self.close(core.moving_average([2, None, 4, None, None, None], 3),
                   [2, 3, 4, 4, None, None])
        self.raises(core.moving_average, ([1], 2), ([1], 0), ([1], -1))

    def test_histogram(self):
        self.assertEqual(core.histogram([0, 1, 2, 3, 4], 2), ([0, 2, 4], [2, 3]))
        self.assertEqual(core.histogram([5, 5, None], 1), ([4.5, 5.5], [2]))
        self.assertEqual(core.histogram([-1, 0, 5, 10, 11], 2, 0, 10), ([0, 5, 10], [1, 2]))
        self.assertEqual(core.histogram([], 2, 0, 2), ([0, 1, 2], [0, 0]))
        self.raises(core.histogram, ([1], 0), ([None], 2), ([1, 2], 2, 3))

    def test_ticks(self):
        self.close(core.nice_ticks(0, 97), [0, 20, 40, 60, 80, 100])
        self.assertEqual(core.nice_ticks(0.1, 0.3, 5), [0.1, 0.15, 0.2, 0.25, 0.3])
        self.close(core.nice_ticks(-3, 7), [-5, 0, 5, 10])
        self.raises(core.nice_ticks, (1, 1), (2, 1), (0, 1, 2))

    def test_format(self):
        self.assertEqual(core.format_measurement(12.3456, 0.123), "12.35 ± 0.12")
        self.assertEqual(core.format_measurement(12347, 234), "12350 ± 230")
        self.assertEqual(core.format_measurement(5, 0.0996), "5.00 ± 0.10")
        self.assertEqual(core.format_measurement(-0.001, 0.5), "0.00 ± 0.50")
        self.assertEqual(core.format_measurement(123.4, 12), "123 ± 12")
        self.raises(core.format_measurement, (1, 0), (1, -0.1))


if __name__ == "__main__":
    unittest.main()
