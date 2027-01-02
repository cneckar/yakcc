import os
import sys
import unittest
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


def d(h, m=0):
    return datetime(2024, 1, 1, h, m)


def convert(kind, value):
    good, _ = core.transform_rows([{"s": value}], {"o": {"source": "s", "type": kind}})
    return good[0]["o"] if good else "ERR"


class BriefTests(unittest.TestCase):
    def test_order(self):
        self.assertEqual(core.execution_order({"c": [], "b": [], "a": ["c", "c"]}), ["b", "c", "a"])
        self.assertEqual(core.execution_order({"z": [], "a": ["z"], "m": []}), ["m", "z", "a"])
        self.assertEqual(core.execution_order({}), [])

    def test_order_errors(self):
        for graph in ({"a": ["x"]}, {"a": ["a"]}, {"a": ["b"], "b": ["a"]}):
            with self.assertRaises(ValueError):
                core.execution_order(graph)

    def test_states(self):
        g = {"a": [], "b": [], "c": ["a", "b"], "d": ["c"], "e": ["a"]}
        self.assertEqual(core.resolve_states(g, {"a": "failed"}),
                         {"a": "failed", "b": "ready", "c": "upstream_failed",
                          "d": "upstream_failed", "e": "upstream_failed"})
        self.assertEqual(core.resolve_states(g, {"a": "success"}),
                         {"a": "success", "b": "ready", "c": "waiting", "d": "waiting", "e": "ready"})
        self.assertEqual(core.resolve_states({"a": [], "b": ["a"]}, {"a": "failed", "b": "success"}),
                         {"a": "failed", "b": "success"})

    def test_states_errors(self):
        for graph, res in (({"a": []}, {"x": "success"}), ({"a": []}, {"a": "done"}), ({"a": ["a"]}, {})):
            with self.assertRaises(ValueError):
                core.resolve_states(graph, res)

    def test_due(self):
        self.assertEqual(core.due_runs(d(0), 60, None, d(2)), [d(0), d(1), d(2)])
        self.assertEqual(core.due_runs(d(0), 60, d(1), d(2, 59)), [d(2)])
        self.assertEqual(core.due_runs(d(0), 30, d(0, 45), d(2, 10), max_runs=2), [d(1, 30), d(2)])
        self.assertEqual(core.due_runs(d(5), 60, None, d(4)), [])
        self.assertEqual(core.due_runs(d(5), 60, d(1), d(6)), [d(5), d(6)])

    def test_due_errors(self):
        with self.assertRaises(ValueError):
            core.due_runs(d(0), 0, None, d(1))
        with self.assertRaises(ValueError):
            core.due_runs(d(0), 60, None, d(1), max_runs=0)

    def test_retry(self):
        self.assertEqual(core.retry_delay(1, 5, 10, 300), 10)
        self.assertEqual(core.retry_delay(3, 3, 10, 300), 40)
        self.assertEqual(core.retry_delay(6, 10, 10, 300), 300)
        self.assertIsNone(core.retry_delay(4, 3, 10, 300))
        with self.assertRaises(ValueError):
            core.retry_delay(0, 3, 10, 300)

    def test_extract(self):
        rows = [{"t": 3, "n": "a"}, {"t": None}, {}, {"t": 2, "n": "b"}, {"t": 3, "n": "c"}, {"t": 1}]
        copy = list(rows)
        self.assertEqual(core.extract_incremental(rows, "t", 1), ([rows[3], rows[0], rows[4]], 3))
        self.assertEqual(core.extract_incremental(rows, "t", None), ([rows[5], rows[3], rows[0], rows[4]], 3))
        self.assertEqual(core.extract_incremental(rows, "t", 3), ([], 3))
        self.assertEqual(rows, copy)

    def test_types(self):
        self.assertEqual([convert("int", v) for v in (" -7 ", "+3", 5)], [-7, 3, 5])
        self.assertEqual([convert("int", v) for v in ("1.5", "1_000", 2.0, True)], ["ERR"] * 4)
        self.assertEqual([convert("bool", v) for v in (" YES ", "1", 1, True, "True")], [True] * 5)
        self.assertEqual([convert("bool", v) for v in ("No", "0", 0, False, "false")], [False] * 5)
        self.assertEqual([convert("bool", v) for v in (2, "y", 1.0)], ["ERR"] * 3)
        self.assertEqual([convert("str", v) for v in ("  a ", 12, "   ")], ["a", "12", None])

    def test_required_defaults_rejects(self):
        mapping = {"z": {"source": "a", "type": "int", "required": True, "default": 1},
                   "k": {"source": "b", "type": "int", "default": "n/a"}}
        self.assertEqual(core.transform_rows([{"a": " ", "b": "q"}, {"a": 2, "b": None, "c": 1}], mapping),
                         ([{"z": 2, "k": "n/a"}], [{"row": {"a": " ", "b": "q"}, "errors": ["z", "k"]}]))
        with self.assertRaises(ValueError):
            core.transform_rows([], {"o": {"source": "s", "type": "date"}})

    def test_merge(self):
        target = [{"a": 1, "b": 1, "v": "x"}, {"a": 1, "b": 2, "v": "y"}]
        incoming = [{"a": 3, "b": 1, "v": "p", "gone": 1}, {"a": 2, "b": 1},
                    {"a": 1, "b": 2, "v": "tmp"}, {"a": 3, "b": 1, "v": "q"}, {"a": 1, "b": 2, "v": "y"}]
        self.assertEqual(core.merge_rows(target, incoming, ["a", "b"]),
                         {"rows": target + [{"a": 3, "b": 1, "v": "q"}, {"a": 2, "b": 1}],
                          "inserted": 2, "updated": 0, "unchanged": 1})
        before = [{"id": 1, "v": 0}]
        self.assertEqual(core.merge_rows(before, [{"id": 1, "n": 5}], ["id"]),
                         {"rows": [{"id": 1, "v": 0, "n": 5}], "inserted": 0, "updated": 1, "unchanged": 0})
        self.assertEqual(before, [{"id": 1, "v": 0}])

    def test_merge_errors(self):
        for t, i, k in (([], [], []), ([{"x": 1}], [], ["id"]), ([], [{"id": None}], ["id"]),
                        ([{"id": 1}, {"id": 1}], [], ["id"])):
            with self.assertRaises(ValueError):
                core.merge_rows(t, i, k)
