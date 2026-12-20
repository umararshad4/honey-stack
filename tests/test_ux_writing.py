"""The automatic UI workflow must ship a usable, offline UX writing skill."""
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[1] / "skills"
UX = SKILLS / "ux-writing"


class UXWriting(unittest.TestCase):
    def test_automatic_skill_is_reachable_from_ui_workflows(self):
        guide = UX / "SKILL.md"
        self.assertTrue(guide.is_file())
        header = guide.read_text(encoding="utf-8").split("---", 2)[1]
        self.assertIn("name: ux-writing", header)
        self.assertNotIn("disable-model-invocation: true", header)
        metadata = (UX / "agents/openai.yaml").read_text(encoding="utf-8")
        self.assertIn("allow_implicit_invocation: true", metadata)
        for skill in ("frontend", "super-animation", "verify"):
            with self.subTest(skill=skill):
                self.assertIn("(../ux-writing/SKILL.md)", (SKILLS / skill / "SKILL.md").read_text(encoding="utf-8"))

    @unittest.skipUnless(shutil.which("node"), "Node.js required to exercise the bundled checker")
    def test_trans_copy_is_scanned_once_with_the_enclosing_role(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "App.tsx"
            source.write_text(
                '<Trans id="confirm">Are you sure?</Trans>\n'
                '<button><Trans>OK</Trans></button>\n'
                '<p><Trans>Are you sure?</Trans></p>\n'
                '<Trans>Changes saved.</Trans>\n'
                '<Trans id="messages.title" />\n',
                encoding="utf-8",
            )
            run = subprocess.run(["node", str(UX / "scripts/check-ux-writing.mjs"), ".", "--json", "--check"],
                                 cwd=tmp, capture_output=True, encoding="utf-8", timeout=20)
            self.assertEqual(run.returncode, 1, run.stderr)
            report = json.loads(run.stdout)
            self.assertEqual(report["roles"], {"body": 3, "button": 1})
            self.assertCountEqual([(item["line"], item["rule"]) for item in report["findings"]],
                                  [(1, "are-you-sure"), (2, "vague"), (3, "are-you-sure")])

    @unittest.skipUnless(shutil.which("node"), "Node.js required to exercise the bundled checker")
    def test_checker_evaluates_controls_and_locale_against_glossary(self):
        checker = UX / "scripts/check-ux-writing.mjs"
        self.assertTrue(checker.is_file())
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            shutil.copy(UX / "examples/ux-writing.json", root)
            for button, label, status, rules in (("OK", "Log in", 1, {"vague", "terms"}),
                                                 ("Save changes", "Sign in", 0, set())):
                with self.subTest(button=button):
                    (root / "App.tsx").write_text(f"<button>{button}</button>", encoding="utf-8")
                    (root / "en.json").write_text(json.dumps({"buttons": {"login": label}}), encoding="utf-8")
                    run = subprocess.run(["node", str(checker), ".", "--json", "--check"],
                                         cwd=root, capture_output=True, encoding="utf-8", timeout=20)
                    self.assertEqual(run.returncode, status, run.stderr)
                    report = json.loads(run.stdout)
                    self.assertEqual(report["strings"], 2)
                    self.assertEqual({item["rule"] for item in report["findings"]}, rules)


if __name__ == "__main__":
    unittest.main()
