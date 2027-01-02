import hashlib
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


class Split(unittest.TestCase):
    def test_per_class_and_sorted(self):
        labels = ["a", "b"] * 4
        self.assertEqual(core.stratified_split(labels, (2, 1, 1)),
                         {"train": [0, 1, 2, 3], "val": [4, 5], "test": [6, 7]})

    def test_remainders_and_ties(self):
        self.assertEqual(core.stratified_split(["x"] * 3, (1, 1, 0)),
                         {"train": [0, 1], "val": [2], "test": []})
        self.assertEqual(core.stratified_split(["x"] * 5, (14, 3, 3)),
                         {"train": [0, 1, 2], "val": [3], "test": [4]})

    def test_empty_and_errors(self):
        self.assertEqual(core.stratified_split([], (8, 1, 1)), {"train": [], "val": [], "test": []})
        for bad in [(1, 1), (0, 0, 0), (2, -1, 1), (0.8, 0.1, 0.1)]:
            with self.assertRaises(ValueError):
                core.stratified_split(["a"], bad)


class Scaler(unittest.TestCase):
    def test_fit_with_missing_and_constant(self):
        s = core.fit_scaler([[1, 5, None], [None, 5, None], [3, 5, None]])
        self.assertEqual(s, {"means": [2.0, 5.0, 0.0], "stds": [1.0, 1.0, 1.0]})
        s = core.fit_scaler([[0.1], [0.1], [0.1]])
        self.assertEqual(s, {"means": [0.1], "stds": [1.0]})

    def test_transform(self):
        scaler = {"means": [2.0, 10.0], "stds": [2.0, 5.0]}
        rows = [[6, None], [None, 0]]
        self.assertEqual(core.transform(rows, scaler), [[2.0, 0.0], [0.0, -2.0]])
        self.assertEqual(rows, [[6, None], [None, 0]])
        self.assertEqual(core.transform([], scaler), [])

    def test_errors(self):
        with self.assertRaises(ValueError):
            core.fit_scaler([])
        with self.assertRaises(ValueError):
            core.fit_scaler([[1, 2], [1]])
        with self.assertRaises(ValueError):
            core.transform([[1]], {"means": [0.0, 0.0], "stds": [1.0, 1.0]})


class Report(unittest.TestCase):
    def test_values(self):
        r = core.classification_report(["b", "a", "a", "a"], ["b", "a", "b", "c"])
        self.assertEqual(r["labels"], ["a", "b", "c"])
        self.assertEqual(r["confusion"], [[1, 1, 1], [0, 1, 0], [0, 0, 0]])
        self.assertAlmostEqual(r["accuracy"], 0.5)
        a, c = r["per_class"]["a"], r["per_class"]["c"]
        self.assertAlmostEqual(a["recall"], 1 / 3)
        self.assertAlmostEqual(a["f1"], 0.5)
        self.assertEqual(c, {"precision": 0.0, "recall": 0.0, "f1": 0.0, "support": 0})
        self.assertAlmostEqual(r["macro_f1"], (0.5 + 2 / 3 + 0) / 3)

    def test_errors(self):
        for t, p in [([], []), (["a"], [])]:
            with self.assertRaises(ValueError):
                core.classification_report(t, p)


class Stopping(unittest.TestCase):
    def check(self, result, best_epoch, best_value, stop):
        self.assertEqual(result, {"best_epoch": best_epoch, "best_value": best_value, "stop_epoch": stop})

    def test_stops_and_ignores_later(self):
        self.check(core.early_stopping([5, 4, 4, 4.5, 1], 2), 1, 4, 3)

    def test_max_and_min_delta_strict(self):
        self.check(core.early_stopping([1.0, 1.5, 2.0], 5, "max", 0.5), 2, 2.0, None)
        self.check(core.early_stopping([2.0, 1.5], 1, "min", 0.5), 0, 2.0, 1)

    def test_nan(self):
        nan = float("nan")
        self.check(core.early_stopping([nan, 3.0, nan], 2), 1, 3.0, None)
        self.check(core.early_stopping([nan, nan], 2), None, None, 1)

    def test_errors(self):
        for args in [([], 1), ([1], 0), ([1], 1, "avg"), ([1], 1, "min", -0.1)]:
            with self.assertRaises(ValueError):
                core.early_stopping(*args)


class Fingerprint(unittest.TestCase):
    def test_equivalences(self):
        f = core.config_fingerprint
        self.assertEqual(f({"a": 1, "b": [2.0, {"c": 3, "_x": 1}]}),
                         f({"b": (2, {"c": 3}), "a": 1.0, "_note": "hi"}))
        self.assertNotEqual(f({"a": True}), f({"a": 1}))

    def test_non_ascii(self):
        text = '{"n":"\u00e9"}'
        expected = hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]
        self.assertEqual(core.config_fingerprint({"n": "\u00e9"}), expected)

    def test_errors(self):
        with self.assertRaises(ValueError):
            core.config_fingerprint({"a": float("inf")})
        with self.assertRaises(TypeError):
            core.config_fingerprint({1: "a"})
        with self.assertRaises(TypeError):
            core.config_fingerprint({"a": {1, 2}})


class Version(unittest.TestCase):
    def test_bumps(self):
        have = ["m-v1.9.0", "m-v1.10.2", "other-v9.0.0", "m-v2.0", "m-v02.0.0", "xm-v5.0.0", "m-v3.0.0-rc"]
        self.assertEqual(core.next_version(have, "m"), "m-v1.10.3")
        self.assertEqual(core.next_version(have, "m", "minor"), "m-v1.11.0")
        self.assertEqual(core.next_version(have, "m", "major"), "m-v2.0.0")

    def test_first_and_literal_name(self):
        self.assertEqual(core.next_version([], "m", "major"), "m-v1.0.0")
        self.assertEqual(core.next_version(["axb-v4.0.0"], "a.b"), "a.b-v1.0.0")

    def test_errors(self):
        with self.assertRaises(ValueError):
            core.next_version([], "m", "build")
        with self.assertRaises(ValueError):
            core.next_version([], "")


if __name__ == "__main__":
    unittest.main()
