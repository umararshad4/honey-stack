"""Windows refuses to open a file while another process replaces it; readers must retry, not crash the hook."""
import builtins
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from honey.rsi import store  # noqa: E402


class WindowsRead(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.jsonl = os.path.join(self.tmp.name, "ledger.jsonl")
        self.json = os.path.join(self.tmp.name, "state.json")
        store.write_jsonl(self.jsonl, [{"id": "b-1"}])
        store.write_json(self.json, {"ok": True})

    def _flaky_open(self, failures):
        real = builtins.open
        left = {"n": failures}

        def fake(file, *a, **k):
            if left["n"]:
                left["n"] -= 1
                raise PermissionError(13, "Permission denied", file)
            return real(file, *a, **k)
        return mock.patch("builtins.open", fake)

    def test_reads_retry_while_a_replace_holds_the_file(self):
        with mock.patch.object(store, "WINDOWS", True), mock.patch.object(store.time, "sleep"):
            with self._flaky_open(3):
                self.assertEqual(store.read_jsonl(self.jsonl), [{"id": "b-1"}])
            with self._flaky_open(3):
                self.assertEqual(store.read_json(self.json), {"ok": True})

    def test_a_lasting_denial_still_raises(self):
        with mock.patch.object(store, "WINDOWS", True), mock.patch.object(store.time, "sleep"):
            with self._flaky_open(store.RETRIES), self.assertRaises(PermissionError):
                store.read_jsonl(self.jsonl)

    def test_posix_does_not_retry(self):
        with mock.patch.object(store, "WINDOWS", False), self._flaky_open(1), self.assertRaises(PermissionError):
            store.read_jsonl(self.jsonl)


if __name__ == "__main__":
    unittest.main()
