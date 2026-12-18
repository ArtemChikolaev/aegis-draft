"""Exercise the actual CLIs with disposable inputs. No network or npm install."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
SKILLS = ROOT / ".claude/skills"
VALIDATOR = SKILLS / "data-contract/tools/validate_data.mjs"


def run(*args, cwd=ROOT, stdin=None, env=None, ok=True):
    result = subprocess.run(args, cwd=cwd, input=stdin, env=env, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30)
    if (result.returncode == 0) != ok:
        raise AssertionError(f"{args} returned {result.returncode}: {result.stdout}")
    return result.stdout


class ToolTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)

    def mock(self):
        run("node", "web/scripts/gen_mock.mjs", "--out", self.work)

    def test_mock_usage_keeps_production_safe(self):
        output = run("node", "web/scripts/gen_mock.mjs", "--out", ok=False)
        self.assertIn(".mock-data", output)
        self.assertNotIn("public/data", output)

    def test_dataset_inventory_matches_client(self):
        self.mock()
        names = run("node", "--input-type=module", "-e", """
            import { REQUIRED_DATA_FILES, DEFERRED_DATA_FILES, OPTIONAL_DATA_FILES }
                from './web/src/data/dataFiles.ts';
            console.log(JSON.stringify([...REQUIRED_DATA_FILES, ...DEFERRED_DATA_FILES, ...OPTIONAL_DATA_FILES]));
        """)
        self.assertCountEqual(json.loads(names), [p.stem for p in self.work.glob("*.json")])

    def test_empty_and_incomplete(self):
        self.assertIn("manifest.json", run("node", VALIDATOR, self.work, ok=False))
        self.mock()
        (self.work / "eventHeroStats.json").unlink()
        self.assertIn("eventHeroStats.json", run("node", VALIDATOR, self.work, ok=False))

    def test_hash_and_production(self):
        self.mock()
        run("node", VALIDATOR, self.work)
        self.assertIn("mock", run("node", VALIDATOR, self.work, "--production", ok=False))
        manifest = self.work / "manifest.json"
        data = json.loads(manifest.read_text())
        data["dataHash"] = "bad"
        manifest.write_text(json.dumps(data))
        self.assertIn("pattern", run("node", VALIDATOR, self.work, ok=False))
        data["dataHash"] = "sha256:" + "0" * 64
        manifest.write_text(json.dumps(data))
        self.assertIn("не совпадает", run("node", VALIDATOR, self.work, ok=False))

    def test_duplicate_group(self):
        self.mock()
        (self.work / "squadSynergy.json").write_text('[{"ids":[1,1],"games":1,"winrate":0.5}]')
        self.assertIn("uniqueItems", run("node", VALIDATOR, self.work, ok=False))

    def test_empty_production_packs(self):
        self.mock()
        (self.work / "packs.json").write_text("[]")
        self.assertIn("packs.json: пустой набор", run("node", VALIDATOR, self.work, "--production", ok=False))

    def test_unused_schema_constraints_checked(self):
        self.mock()
        script = self.work / VALIDATOR.relative_to(ROOT)
        script.parent.mkdir(parents=True)
        shutil.copy(VALIDATOR, script)
        lib = self.work / "web/scripts/lib"
        lib.mkdir(parents=True)
        shutil.copy(ROOT / "web/scripts/lib/data_hash.mjs", lib)
        shutil.copytree(ROOT / "schema", self.work / "schema")
        path = self.work / "schema/manifest.schema.json"
        schema = json.loads(path.read_text())
        for field in ({"type": "bogus"}, {"bogus": 1}, {"$ref": "#/definitions/bogus"}):
            schema["properties"]["unused"] = field
            path.write_text(json.dumps(schema))
            self.assertIn("bogus", run("node", script, self.work, ok=False))

    def test_audit_requires_real_rows(self):
        skill = SKILLS / "reference-parity-audit"
        cli = skill / "tools/validate_audit.mjs"
        template = (skill / "references/audit-template.md").read_text()
        report = self.work / "audit.md"
        empty = template.replace("URL/версия:", "URL/версия: https://example.invalid/")
        report.write_text(empty)
        run("node", cli, report, ok=False)
        row = "| Draft | 5 slots | 5 slots | `parity` | run 42 | keep |"
        matrix_only = empty.replace("| Golden path | | | | | |", row)
        report.write_text(matrix_only)
        self.assertIn("BACKLOG", run("node", cli, report, ok=False))
        full = matrix_only.replace("- PRD:", "- PRD: unchanged").replace("- BACKLOG:", "- BACKLOG: unchanged")
        report.write_text(full)
        run("node", cli, report)
        for bad in (row.replace("run 42", ""), row.replace("parity", "maybe")):
            report.write_text(full.replace(row, row + "\n" + bad))
            run("node", cli, report, ok=False)

    def test_scan_working_tree(self):
        run("git", "init", "-q", cwd=self.work)
        script = Path("tools/harness/antipatterns_grep.sh")
        (self.work / script.parent).mkdir(parents=True)
        shutil.copy(ROOT / script, self.work / script)
        manifest = self.work / "web/public/data/manifest.json"
        manifest.parent.mkdir(parents=True)
        self.assertIn("manifest", run("bash", script, cwd=self.work, ok=False))
        for bad in ("{", "{}", '{"ratingModelVersion":\n"Mock-2"}'):
            manifest.write_text(bad)
            self.assertIn("Данные:", run("bash", script, cwd=self.work, ok=False))
        manifest.write_text('{"ratingModelVersion":"v1"}')
        (self.work / ".gitignore").write_text("ignored.ts\n")
        (self.work / "ignored.ts").write_text("const hard_support = 1")
        run("bash", script, cwd=self.work)
        (self.work / "new.ts").write_text("const hard_support = 1")
        for stage in (False, True):
            if stage:
                run("git", "add", "new.ts", cwd=self.work)
            self.assertIn("new.ts", run("bash", script, cwd=self.work, ok=False))
        (self.work / "new.ts").write_text("const support = 2")
        fake = self.work / "git"
        fake.write_text('#!/bin/sh\nif [ "$1" = grep ]; then exit 2; fi\nexit 0\n')
        fake.chmod(0o755)
        env = dict(os.environ, PATH=f"{self.work}:{os.environ['PATH']}")
        self.assertIn("git grep", run("bash", script, cwd=self.work, env=env, ok=False))

    def test_edit_hooks_from_subdirectory(self):
        for config, tool, args in [
            (".claude/settings.json", "Edit", {"file_path": str(ROOT / "schema/players.schema.json")}),
            (".codex/hooks.json", "apply_patch", {"command": "*** Begin Patch\n*** Update File: ../schema/players.schema.json\n*** End Patch"}),
        ]:
            with self.subTest(config=config):
                hook, = json.loads((ROOT / config).read_text())["hooks"]["PostToolUse"]
                self.assertTrue(re.search(hook["matcher"], tool))
                command = hook["hooks"][0]["command"]
                self.assertNotIn("/Users/", command)
                event = dict(tool_name=tool, cwd=str(ROOT / "web"), tool_input=args)
                output = run("sh", "-c", command, cwd=ROOT / "web", stdin=json.dumps(event),
                             env=dict(os.environ, CLAUDE_PROJECT_DIR=str(ROOT)))
                payload = json.loads(output)["hookSpecificOutput"]
                self.assertEqual(payload["hookEventName"], "PostToolUse")
                self.assertIn("вручную", payload["additionalContext"])
        self.assertEqual(run("python3", "tools/harness/edit_hint.py", stdin='{"tool_input":{"file_path":"README.md"}}'), "")

    def test_launch_commands(self):
        entries = json.loads((ROOT / ".claude/launch.json").read_text())["configurations"]
        self.assertCountEqual([e["name"] for e in entries], ["web-dev", "web-preview", "web-preview-pages"])
        for entry in entries:
            scripts = json.loads((ROOT / entry["cwd"] / "package.json").read_text())["scripts"]
            self.assertEqual(entry["runtimeExecutable"], "npm")
            self.assertEqual(entry["runtimeArgs"][0], "run")
            self.assertIn(entry["runtimeArgs"][1], scripts)
            self.assertEqual(entry["port"], 5273)
            self.assertIn(str(entry["port"]), entry["runtimeArgs"])

    def test_pages_checks_real_data_before_build(self):
        jobs = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
        commands = "\n".join(step.get("run", "") for step in jobs["deploy"]["steps"])
        self.assertNotIn("gen:mock", commands)
        self.assertLess(commands.index("make data-check"), commands.index("npm run build"))

    def test_calibration_repeatable(self):
        self.mock()
        packs = self.work / "packs.json"
        cmd = ("node", SKILLS / "scoring-model/tools/calibrate_ovr.mjs", packs, "--ref", packs)
        output = run(*cmd)
        self.assertNotIn("NaN", output)
        self.assertIn("Quick Draft", output)
        self.assertEqual(output, run(*cmd))
        packs.write_text("[]")
        self.assertIn("разброс OVR", run(*cmd, ok=False))
