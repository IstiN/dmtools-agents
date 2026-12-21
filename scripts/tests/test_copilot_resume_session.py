#!/usr/bin/env python3
"""Tests for COPILOT_RESUME_SESSION handling in scripts/providers/copilot.sh.

A stub `copilot` executable records its argv, so no real CLI, token or network
is involved.
"""
import os
import stat
import subprocess
import tempfile
import unittest

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))
RUN_AGENT = os.path.join(os.path.dirname(TESTS_DIR), "run-agent.sh")

STUB = """#!/bin/bash
if [ "${1:-}" = "--help" ]; then echo "--session-id --sandbox"; exit 0; fi
echo "STUB_ARGS: $*"
echo "STUB_HOME: ${COPILOT_HOME:-<unset>}"
echo "● ok"
cat >/dev/null
"""


class CopilotResumeSessionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        stub = os.path.join(self.tmp.name, "copilot")
        with open(stub, "w") as f:
            f.write(STUB)
        os.chmod(stub, os.stat(stub).st_mode | stat.S_IEXEC)
        self.prompt = os.path.join(self.tmp.name, "prompt.txt")
        with open(self.prompt, "w") as f:
            f.write("do the task")

    def run_agent(self, extra_env=None, pass_args=()):
        env = {
            "HOME": self.tmp.name,
            "PATH": self.tmp.name + os.pathsep + os.environ["PATH"],
            "AI_AGENT_PROVIDER": "copilot",
            "COPILOT_GITHUB_TOKEN": "test-token",
        }
        env.update(extra_env or {})
        result = subprocess.run(
            ["bash", RUN_AGENT] + list(pass_args) + [self.prompt],
            cwd=self.tmp.name, env=env, capture_output=True, text=True, timeout=60,
        )
        out = result.stdout + result.stderr
        stub_lines = [l for l in out.splitlines() if l.startswith("STUB_ARGS:")]
        self.assertEqual(result.returncode, 0, out)
        self.assertEqual(len(stub_lines), 1, out)
        return stub_lines[0], out

    def test_pins_run_to_the_given_session(self):
        args, out = self.run_agent({"COPILOT_RESUME_SESSION": "session-abc"})
        self.assertIn("--resume session-abc", args)
        self.assertIn("pinned via COPILOT_RESUME_SESSION", out)

    def test_pin_wins_over_derived_session(self):
        args, _ = self.run_agent({
            "COPILOT_RESUME_SESSION": "session-abc",
            "COPILOT_SESSION_ID": "11111111-1111-1111-1111-111111111111",
            "COPILOT_SESSION_NAME": "derived-name",
        })
        self.assertIn("--resume session-abc", args)
        self.assertNotIn("derived-name", args)

    def test_pin_keeps_default_copilot_home(self):
        # The derived-session setup would redirect COPILOT_HOME to an isolated
        # cache where the pinned session (and its MCP OAuth tokens) is absent.
        _, out = self.run_agent({"COPILOT_RESUME_SESSION": "session-abc"})
        self.assertIn("STUB_HOME: <unset>", out)

    def test_session_disabled_ignores_pin(self):
        args, out = self.run_agent({"COPILOT_RESUME_SESSION": "session-abc",
                                    "COPILOT_SESSION_ENABLED": "false"})
        self.assertNotIn("session-abc", args)
        self.assertNotIn("pinned via COPILOT_RESUME_SESSION", out)

    def test_explicit_resume_argument_wins_over_pin(self):
        args, out = self.run_agent({"COPILOT_RESUME_SESSION": "session-abc"},
                                   pass_args=("--resume=explicit",))
        self.assertIn("--resume=explicit", args)
        self.assertNotIn("session-abc", args)
        self.assertNotIn("pinned via COPILOT_RESUME_SESSION", out)


if __name__ == "__main__":
    unittest.main()
