import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


class TestBrief(unittest.TestCase):
    def close(self, got, want):
        self.assertEqual(len(got), len(want), got)
        for g, w in zip(got, want):
            if w is None:
                self.assertIsNone(g)
            else:
                self.assertAlmostEqual(g, w, delta=1e-9)

    def raises(self, fn, *cases):
        for args in cases:
            with self.subTest(args=args), self.assertRaises(ValueError):
                fn(*args)

    def test_calibrate(self):
        st = [(20, 200), (0, 0), (10, 50)]
        self.close(core.calibrate([5, 10, 25, -1, 0, 20], st), [25, 50, None, None, 0, 200])
        self.close(core.calibrate([25, -2, 15], st, extrapolate=True), [275, -10, 125])
        self.assertEqual(core.calibrate([], st), [])

    def test_calibrate_errors(self):
        self.raises(core.calibrate, ([1], [(0, 0)]), ([1], [(0, 0), (2, 1), (0, 3)]))

    def test_median(self):
        data = [1, 9, 2, 3, 100, 4]
        self.close(core.median_filter(data, 3), [1, 2, 3, 3, 4, 4])
        self.assertEqual(data, [1, 9, 2, 3, 100, 4])
        self.close(core.median_filter([5, 1, 4, 2, 3], 5), [5, 4, 3, 3, 3])
        self.assertEqual(core.median_filter([], 3), [])
        self.raises(core.median_filter, ([1, 2, 3], 2), ([1, 2, 3], 0), ([1, 2, 3], -3))

    def test_baseline(self):
        x = [0, 1, 2, 3, 4]
        self.close(core.subtract_baseline(x, [1, 2, 10, 4, 5], [(0, 1), (3, 4)]), [0, 0, 7, 0, 0])
        # x=1 lies in both regions and must count once
        self.close(core.subtract_baseline([0, 1, 2], [0, 3, 0], [(0, 1), (1, 2)]), [-1, 2, -1])

    def test_baseline_errors(self):
        self.raises(core.subtract_baseline,
                    ([0, 1], [1], [(0, 1)]),
                    ([0, 0], [1, 2], [(0, 1)]),
                    ([0, 1], [1, 2], [(0, 1), (3, 2)]),
                    ([0, 1], [1, 2], [(0, 0)]))

    def test_peaks(self):
        self.assertEqual(core.find_peaks([0, 5, 0, 3, 3, 3, 0, 9], 1), [1, 4])
        self.assertEqual(core.find_peaks([0, 2, 2, 0, 1, 0], 2), [1])
        self.assertEqual(core.find_peaks([3, 3, 1, 2, 2, 4], 0), [])
        self.assertEqual(core.find_peaks([0, 4, 0, 6, 0, 5, 0], 0, min_distance=3), [3])
        self.assertEqual(core.find_peaks([0, 5, 0, 5, 0], 0, 3), [1])
        # the discarded middle peak must not block the last one
        self.assertEqual(core.find_peaks([0, 9, 0, 8, 0, 7, 0], 0, 3), [1, 5])
        self.raises(core.find_peaks, ([0, 1, 0], 0, 0))

    def test_integrate(self):
        self.assertAlmostEqual(core.integrate([0, 1, 2], [0, 2, 0], 0, 2), 2.0)
        self.assertAlmostEqual(core.integrate([0, 2, 4], [0, 4, 4], 1, 3), 7.0)
        self.assertAlmostEqual(core.integrate([0, 4], [-4, 4], 0, 1), -3.0)
        self.assertEqual(core.integrate([0, 1], [1, 1], 0.5, 0.5), 0.0)

    def test_integrate_errors(self):
        self.raises(core.integrate,
                    ([0, 1], [1], 0, 1), ([0], [1], 0, 0), ([1, 0], [1, 1], 0, 1),
                    ([0, 1], [1, 1], 1, 0), ([0, 1], [1, 1], -1, 1), ([0, 1], [1, 1], 0, 2))

    def check(self, got, mean, chi, sigma):
        self.assertEqual(set(got), {"mean", "chi2_red", "sigma"})
        self.close([got["mean"], got["chi2_red"], got["sigma"]], [mean, chi, sigma])

    def test_combine(self):
        self.check(core.combine_measurements([10, 12], [1, 1]), 11, 2, 1)
        self.check(core.combine_measurements([5.0], [0.2]), 5, None, 0.2)
        self.check(core.combine_measurements([10, 10.5], [1, 1]), 10.25, 0.125, 0.5 ** 0.5)
        self.check(core.combine_measurements([0, 5], [1, 2]), 1, 5, 2)

    def test_combine_errors(self):
        self.raises(core.combine_measurements, ([], []), ([1], [1, 2]), ([1, 2], [1, 0]), ([1], [-1]))

    def test_format(self):
        for v, s, want in ((3.14159, 0.0234, "3.14 ± 0.02"),
                           (1234.5, 123, "1230 ± 120"),
                           (7.0, 0.96, "7.0 ± 1.0"),
                           (5, 0.0196, "5.000 ± 0.020"),
                           (2.675, 0.02, "2.68 ± 0.02"),
                           (-2.5, 3, "-3 ± 3"),
                           (-0.001, 0.5, "0.0 ± 0.5"),
                           (123456, 2500, "123000 ± 3000"),
                           (0.0000123, 0.000002, "0.000012 ± 0.000002")):
            with self.subTest(value=v, sigma=s):
                self.assertEqual(core.format_measurement(v, s), want)

    def test_format_errors(self):
        self.raises(core.format_measurement, (1, 0), (1, -1))


if __name__ == '__main__':
    unittest.main()
