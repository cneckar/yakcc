import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


class TestLearningRate(unittest.TestCase):
    def test_schedule(self):
        f = lambda s: core.learning_rate(s, 1.0, 4, 14, 0.2)
        for step, want in [(0, 0.25), (3, 1.0), (4, 1.0), (9, 0.6), (14, 0.2), (100, 0.2)]:
            self.assertAlmostEqual(f(step), want, delta=1e-9)
        self.assertAlmostEqual(core.learning_rate(0, 0.5, 0, 10), 0.5, delta=1e-9)

    def test_errors(self):
        for args in [(-1, 1.0, 0, 10), (0, 1.0, -1, 10), (0, 1.0, 0, 0),
                     (0, 1.0, 10, 10), (0, 1.0, 0, 10, -0.1), (0, 1.0, 0, 10, 2.0)]:
            with self.assertRaises(ValueError):
                core.learning_rate(*args)


class TestEarlyStopping(unittest.TestCase):
    def test_behaviour(self):
        es = core.early_stopping
        self.assertEqual(es([1.0, 0.8, 0.9, 0.8, 0.5], 2), {"best_epoch": 1, "stop_epoch": 3})
        self.assertEqual(es([0.5, 0.7, 0.6], 3, "max"), {"best_epoch": 1, "stop_epoch": None})
        self.assertEqual(es([1.0, 0.75, 0.5], 2, "min", 0.25), {"best_epoch": 2, "stop_epoch": None})
        self.assertEqual(es([float("nan"), 2.0, float("nan")], 1), {"best_epoch": None, "stop_epoch": 0})
        self.assertEqual(es([2.0, float("nan")], 1), {"best_epoch": 0, "stop_epoch": 1})
        self.assertEqual(es([], 1), {"best_epoch": None, "stop_epoch": None})

    def test_errors(self):
        for args in [([1.0], 0), ([1.0], 1, "avg"), ([1.0], 1, "min", -1.0)]:
            with self.assertRaises(ValueError):
                core.early_stopping(*args)


def cps(*pairs):
    return [{"step": s, "metric": m} for s, m in pairs]


class TestCheckpoints(unittest.TestCase):
    def test_behaviour(self):
        d = core.checkpoints_to_delete
        c = cps((30, 0.4), (10, 0.2), (20, 0.9), (40, None))
        self.assertEqual(d(c, 1, 1), [20, 30])
        self.assertEqual(d(c, 1, 1, "max"), [10, 30])
        self.assertEqual(d(c, 0, 0), [10, 20, 30, 40])
        self.assertEqual(d(c, 9, 0), [])
        self.assertEqual(d(cps((1, 0.5), (2, 0.5)), 0, 1), [1])
        self.assertEqual(d(cps((1, None), (2, None)), 0, 2), [1, 2])
        self.assertEqual(d(cps((1, 0.1), (2, 0.5)), 1, 1), [])

    def test_errors(self):
        d = core.checkpoints_to_delete
        for args in [([], -1, 0), ([], 0, -1), ([], 0, 0, "avg"), (cps((1, 0.1), (1, 0.2)), 1, 1)]:
            with self.assertRaises(ValueError):
                d(*args)


class TestThreshold(unittest.TestCase):
    def check(self, labels, scores, t, f1):
        r = core.best_threshold(labels, scores)
        self.assertEqual(r["threshold"], t)
        self.assertAlmostEqual(r["f1"], f1, delta=1e-9)

    def test_behaviour(self):
        self.check([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8], 0.35, 0.8)
        self.check([1, 0, 0, 1], [0.9, 0.8, 0.7, 0.6], 0.9, 2 / 3)
        self.check([0, 1], [0.5, 0.5], 0.5, 2 / 3)

    def test_errors(self):
        for args in [([], []), ([1], [0.1, 0.2]), ([0, 0], [0.1, 0.2]), ([1, 2], [0.1, 0.2])]:
            with self.assertRaises(ValueError):
                core.best_threshold(*args)


class TestFingerprint(unittest.TestCase):
    def test_values(self):
        f = core.config_fingerprint
        self.assertEqual(f({}), "44136fa355b3")
        self.assertEqual(f({"lr": 0.1, "epochs": 10.0}), "1a7ac2b45d80")
        self.assertEqual(f({"model": "mlp", "layers": (64, 32), "seed": 7}, ["seed"]), "59af0d2437b8")
        self.assertEqual(f({"a": {"y": 1, "x": "é"}}), "4d4f357d9d8b")
        self.assertNotEqual(f({"a": True}), f({"a": 1}))
        self.assertNotEqual(f({"a": {"seed": 1}}, ["seed"]), f({"a": {}}))

    def test_errors(self):
        f = core.config_fingerprint
        for bad in [[1], {"a": {1, 2}}, {"a": {1: 2}}]:
            with self.assertRaises(TypeError):
                f(bad)
        with self.assertRaises(ValueError):
            f({"a": [float("inf")]})


class TestNextVersion(unittest.TestCase):
    def test_behaviour(self):
        n = core.next_version
        e = ["v1.2.3", "v1.10.0", "v1.9.9"]
        self.assertEqual(n(e), "v1.10.1")
        self.assertEqual(n(e, "minor"), "v1.11.0")
        self.assertEqual(n(e, "major"), "v2.0.0")
        self.assertEqual(n([], "major"), "v1.0.0")
        self.assertEqual(n(["2.0.0", "v02.0.0", "v3.0", "v4.0.0-rc1", "latest"]), "v1.0.0")

    def test_errors(self):
        with self.assertRaises(ValueError):
            core.next_version([], "build")


if __name__ == "__main__":
    unittest.main()
