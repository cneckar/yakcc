import copy
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))
import core


def ver(i, city, start, end=None):
    return {"id": i, "city": city, "valid_from": start, "valid_to": end}


class Incremental(unittest.TestCase):
    def test_strict_and_sorted(self):
        rows = [{"i": 1, "v": 13}, {"i": 2, "v": 10}, {"i": 3}, {"i": 4, "v": 12}, {"i": 5, "v": 13}]
        before = copy.deepcopy(rows)
        sel, mark = core.select_incremental(rows, "v", 10)
        self.assertEqual(([r["i"] for r in sel], mark), ([4, 1, 5], 13))
        self.assertEqual(rows, before)

    def test_lookback_and_first_run(self):
        rows = [{"v": 9}, {"v": 8}, {"v": None}]
        self.assertEqual(core.select_incremental(rows, "v", 10, 2), ([{"v": 9}], 10))
        self.assertEqual(core.select_incremental(rows, "v", None, 5), ([{"v": 8}, {"v": 9}], 9))
        self.assertEqual(core.select_incremental([], "v", None), ([], None))
        with self.assertRaises(ValueError):
            core.select_incremental(rows, "v", 10, -1)


class Coerce(unittest.TestCase):
    def one(self, kind, value):
        return core.coerce_row({"a": value}, {"a": {"type": kind}})

    def test_mapping_and_defaults(self):
        schema = {"id": {"type": "int", "source": "ID", "required": True},
                  "r": {"type": "str", "required": True, "default": "n/a"},
                  "o": {"type": "str"}}
        self.assertEqual(core.coerce_row({"ID": " -007 ", "r": "  ", "x": 1}, schema),
                         ({"id": -7, "r": "n/a", "o": None}, []))

    def test_errors_in_order(self):
        schema = {"d": {"type": "date"}, "n": {"type": "int"}, "w": {"type": "str", "required": True}}
        self.assertEqual(core.coerce_row({"d": "2023-02-29", "n": "1.5"}, schema),
                         (None, [("d", "invalid"), ("n", "invalid"), ("w", "missing")]))

    def test_types(self):
        self.assertEqual(self.one("bool", " YES "), ({"a": True}, []))
        self.assertIs(self.one("bool", 0)[0]["a"], False)
        self.assertEqual(self.one("bool", 2)[1], [("a", "invalid")])
        self.assertEqual(self.one("int", True)[1], [("a", "invalid")])
        self.assertEqual(self.one("int", "1_000")[1], [("a", "invalid")])
        self.assertEqual(self.one("str", 5)[1], [("a", "invalid")])
        self.assertEqual(self.one("date", " 2024-02-29 "), ({"a": "2024-02-29"}, []))
        self.assertEqual(self.one("date", "20240229")[1], [("a", "invalid")])
        with self.assertRaises(ValueError):
            core.coerce_row({}, {"a": {"type": "float"}})


class Dedupe(unittest.TestCase):
    def test_latest(self):
        rows = [{"id": 1, "t": 5, "n": "a"}, {"id": 2, "n": "b"}, {"id": 1, "t": 3, "n": "c"},
                {"id": 2, "t": 0, "n": "d"}, {"id": 1, "t": 5, "n": "e"}, {"id": 2, "t": None, "n": "f"}]
        self.assertEqual([r["n"] for r in core.dedupe_latest(rows, ["id"], "t")], ["e", "d"])

    def test_bad_keys(self):
        with self.assertRaises(ValueError):
            core.dedupe_latest([{"id": None}], ["id"], "t")
        with self.assertRaises(ValueError):
            core.dedupe_latest([], [], "t")


class Upsert(unittest.TestCase):
    def test_default_compare(self):
        src = [{"id": 3, "n": "c"}, {"id": 1, "n": "A"}, {"id": 2, "n": "b"}, {"id": 4, "z": None}]
        tgt = [{"id": 1, "n": "a"}, {"id": 2, "n": "b", "at": 9}, {"id": 4}, {"id": 5}]
        self.assertEqual(core.plan_upsert(src, tgt, ["id"]),
                         {"insert": [src[0]], "update": [src[1]], "unchanged": [src[2], src[3]], "delete": []})

    def test_compare_and_delete(self):
        out = core.plan_upsert([{"id": 1, "n": "A", "q": 2}],
                               [{"id": 9}, {"id": 1, "n": "a", "q": 2}, {"id": 2}],
                               ["id"], compare=["q"], delete_missing=True)
        self.assertEqual(out["unchanged"], [{"id": 1, "n": "A", "q": 2}])
        self.assertEqual(out["delete"], [{"id": 9}, {"id": 2}])

    def test_errors(self):
        for src, tgt in (([{"id": 1}, {"id": 1}], []), ([], [{"id": 1}, {"id": 1}]), ([], [{}])):
            with self.assertRaises(ValueError):
                core.plan_upsert(src, tgt, ["id"])


class Scd2(unittest.TestCase):
    def run_it(self, history, snapshot, as_of="2024-03-01", **kw):
        return core.apply_scd2(history, snapshot, ["id"], ["city"], as_of, **kw)

    def test_change_and_new(self):
        history = [{**ver(1, "Oslo", "2024-01-01"), "sk": 10}, ver(2, "Rome", "2024-01-01", "2024-02-01")]
        before = copy.deepcopy(history)
        out = self.run_it(history, [{"id": 2, "city": "Rome"}, {"id": 1, "city": "Bergen", "junk": 0}])
        self.assertEqual(out, [{**ver(1, "Oslo", "2024-01-01", "2024-03-01"), "sk": 10}, before[1],
                               ver(2, "Rome", "2024-03-01"), ver(1, "Bergen", "2024-03-01")])
        self.assertEqual(history, before)

    def test_unchanged_and_same_day(self):
        history = [ver(1, "Oslo", "2024-03-01")]
        self.assertEqual(self.run_it(history, [{"id": 1, "city": "Oslo", "x": 1}]), history)
        self.assertEqual(self.run_it(history, [{"id": 1}]), [ver(1, None, "2024-03-01")])

    def test_close_missing(self):
        history = [ver(1, "Oslo", "2024-03-01")]
        self.assertEqual(self.run_it(history, []), history)
        self.assertEqual(self.run_it(history, [], close_missing=True),
                         [ver(1, "Oslo", "2024-03-01", "2024-03-01")])

    def test_errors(self):
        future = [ver(1, "Oslo", "2024-04-01")]
        with self.assertRaises(ValueError):
            self.run_it(future, [{"id": 1, "city": "Rome"}])
        with self.assertRaises(ValueError):
            self.run_it(future, [], close_missing=True)
        with self.assertRaises(ValueError):
            self.run_it([], [{"id": 1}, {"id": 1}])


class Batches(unittest.TestCase):
    def test_partitions(self):
        rows = [{"d": "b", "i": 1}, {"i": 2}, {"d": "b", "i": 3}, {"d": "b", "i": 4}, {"d": None, "i": 5}]
        self.assertEqual(core.make_batches(rows, 2, "d"), [
            {"partition": "b", "batch": 1, "rows": [rows[0], rows[2]]},
            {"partition": "b", "batch": 2, "rows": [rows[3]]},
            {"partition": None, "batch": 1, "rows": [rows[1], rows[4]]}])

    def test_no_partition_and_edges(self):
        self.assertEqual(core.make_batches([{"i": 1}, {"i": 2}], 2),
                         [{"partition": None, "batch": 1, "rows": [{"i": 1}, {"i": 2}]}])
        self.assertEqual(core.make_batches([], 3), [])
        with self.assertRaises(ValueError):
            core.make_batches([], 0)


if __name__ == "__main__":
    unittest.main()
