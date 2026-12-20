"""Batu's complete UI collection must be discoverable and usable offline."""
import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[1] / "skills"
NAMES = """canvas-navigation chart-motion cursor-craft data-formatting date-craft
dimensional-icons drag-physics editor-craft focus-flow hover-intent interaction-states
line-illustrations liquid-glass list-motion marquee-select media-controls page-transitions
perceived-speed resizable-panels smart-guides surface-morph table-behaviors text-motion
toast-stack typography-details ui-casing ux-writing""".split()


class DesignSkills(unittest.TestCase):
    def test_all_27_skills_have_required_ui_routes(self):
        catalog = SKILLS / "frontend/references/batu.md"
        routes = re.findall(r"^\| \[([\w-]+)\]\(\.\./\.\./\1/SKILL\.md\) \| .+ \|$",
                            catalog.read_text(encoding="utf-8"), re.M)
        self.assertCountEqual(routes, NAMES)
        for entry in ("frontend", "honey", "super-animation", "verify", "qa", "review", "ux-writing"):
            page = SKILLS / entry / "SKILL.md"
            links = re.findall(r"\]\(([^)]*references/batu\.md)\)", page.read_text(encoding="utf-8"))
            self.assertTrue(any((page.parent / link).resolve() == catalog for link in links), entry)

    def test_complete_collection_is_automatic_on_both_hosts(self):
        for name in NAMES:
            with self.subTest(skill=name):
                root = SKILLS / name
                guide = (root / "SKILL.md").read_text(encoding="utf-8")
                header, body = guide.split("\n---\n", 1)
                self.assertTrue(body.lstrip().startswith("# "))
                self.assertIn(f"name: {name}\n", header)
                self.assertIn("license: MIT", header)
                self.assertIn("batuhankarasakal/Skills", header)
                self.assertNotIn("disable-model-invocation: true", header)
                agent = (root / "agents/openai.yaml").read_text(encoding="utf-8")
                self.assertRegex(agent, r'(?m)^  display_name: "[^"]+"$')
                self.assertIn("allow_implicit_invocation: true", agent)
                for filename in re.findall(r"(?:scripts|examples)/[\w.-]+\.(?:m?js|css|json|html)\b", guide):
                    self.assertTrue((root / filename).is_file(), filename)

    @unittest.skipUnless(shutil.which("node"), "Node.js required for design helpers")
    def test_local_tools_run_from_another_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp)
            (project / "src").mkdir()
            (project / "src" / "App.tsx").write_text("<button>Save changes</button>", encoding="utf-8")
            for name in NAMES:
                with self.subTest(skill=name):
                    root = Path(tmp) / "plugin cache" / name
                    shutil.copytree(SKILLS / name, root)
                    if name == "line-illustrations":
                        args = ["render-illustration.mjs", str(root / "examples/previews.json"), "output", "--static"]
                    else:
                        tool = "scan-casing.mjs" if name == "ui-casing" else f"check-{name}.mjs"
                        args = [tool, "src", "--json"]
                    run = subprocess.run(["node", str(root / "scripts" / args[0]), *args[1:]],
                                         cwd=tmp, capture_output=True, encoding="utf-8", timeout=30)
                    self.assertEqual(run.returncode, 0, run.stderr)
                    if name == "line-illustrations":
                        self.assertTrue(list((project / "output").glob("*.svg")))
                    else:
                        self.assertIsInstance(json.loads(run.stdout), (dict, list))


if __name__ == "__main__":
    unittest.main()
