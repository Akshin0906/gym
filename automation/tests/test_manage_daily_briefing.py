from __future__ import annotations

import fcntl
import json
import os
import plistlib
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path


SOURCE_AUTOMATION = Path(__file__).resolve().parents[1]
# Pinned in the installer, in briefing/constants.py, and in the guide itself.
# The fixture guide must declare it or the staged-release check refuses.
EVIDENCE_GUIDE_VERSION = "2026-12-14-training-only-v2"
DAILY_LABEL = "com.workout-tracker.codex-daily-briefing"
AWAKE_LABEL = "com.workout-tracker.codex-keep-awake"


class ManageDailyBriefingTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary.cleanup)
        self.base = Path(self._temporary.name)
        self.project = self.base / "project"
        self.automation = self.project / "automation"
        self.home = self.base / "home"
        self.runtime = self.base / "runtime"
        self.launchctl_state = self.base / "launchctl-state"
        self.launchctl_log = self.base / "launchctl.jsonl"
        self.doctor_log = self.base / "doctor.jsonl"
        self.automation.mkdir(parents=True)
        (self.home / ".codex").mkdir(parents=True)
        self.launchctl_state.mkdir()

        for name in (
            "manage_daily_briefing.sh",
            "com.workout-tracker.codex-daily-briefing.plist",
            "com.workout-tracker.codex-keep-awake.plist",
        ):
            shutil.copy2(SOURCE_AUTOMATION / name, self.automation / name)

        (self.project / ".env").write_text(
            "CLOUD_AUTOMATION_SECRET=fixture-cloud-secret\n", encoding="utf-8"
        )
        (self.home / ".codex" / "auth.json").write_text(
            json.dumps({"auth_mode": "chatgpt", "token": "fixture"}) + "\n",
            encoding="utf-8",
        )
        (self.home / ".codex" / "auth.json").chmod(0o600)
        self._write_release_fixture()
        self.fake_launchctl = self._write_fake_launchctl()
        self.fake_mv = self._write_fake_mv()

    # Mirrors BRIEFING_MODULES in manage_daily_briefing.sh. The fixture ships a
    # real package so the release staging path is exercised end to end: if the
    # installer forgets to stage a module, the staged entrypoint fails to import
    # and the update must refuse before touching the live installation.
    BRIEFING_MODULES = (
        "__init__.py",
        "errors.py",
        "constants.py",
        "primitives.py",
        "models.py",
        "safety.py",
        "textutil.py",
        "measurement.py",
        "cloudclient.py",
        "evidence.py",
        "catchup.py",
        "memory.py",
        "validation.py",
        "publishing.py",
    )

    def _write_briefing_package(self) -> None:
        package = self.automation / "briefing"
        package.mkdir(parents=True, exist_ok=True)
        for name in self.BRIEFING_MODULES:
            if name == "measurement.py":
                continue
            (package / name).write_text(
                f'"""Fixture stub for {name}."""\n', encoding="utf-8"
            )
        (package / "measurement.py").write_text(
            textwrap.dedent(
                """\
                \"\"\"Fixture measurement module.

                Only the behaviour the release check asserts is implemented.
                \"\"\"

                from __future__ import annotations


                def estimated_one_rep_max(weight_lbs, reps):
                    if weight_lbs is None or reps is None:
                        return None
                    if weight_lbs <= 0 or reps < 1:
                        return None
                    if reps == 1:
                        return float(weight_lbs)
                    return float(weight_lbs) * (1.0 + float(reps) / 30.0)


                def top_estimated_one_rep_max(rows):
                    estimates = [
                        value
                        for row in rows
                        for value in (
                            estimated_one_rep_max(row.get("weightLbs"), row.get("reps")),
                        )
                        if value is not None
                    ]
                    return round(max(estimates), 2) if estimates else None
                """
            ),
            encoding="utf-8",
        )
        fixtures = self.automation / "shared_fixtures"
        fixtures.mkdir(parents=True, exist_ok=True)
        (fixtures / "calculations.json").write_text(
            json.dumps({"version": 1, "estimatedOneRepMax": []}) + "\n",
            encoding="utf-8",
        )

    def _write_release_fixture(self) -> None:
        self._write_briefing_package()
        (self.automation / "run_codex_daily_briefing.sh").write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"\n'
            'exec /usr/bin/python3 "$SCRIPT_DIR/daily_briefing_runner.py" "$@"\n',
            encoding="utf-8",
        )
        (self.automation / "run_codex_daily_briefing.sh").chmod(0o700)
        (self.automation / "daily_briefing_runner.py").write_text(
            textwrap.dedent(
                """\
                from __future__ import annotations

                import json
                import os
                import stat
                import sys
                import time
                from pathlib import Path

                _MODULE_DIR = str(Path(__file__).resolve().parent)
                if _MODULE_DIR not in sys.path:
                    sys.path.append(_MODULE_DIR)

                from briefing.measurement import (  # noqa: E402
                    estimated_one_rep_max,
                    top_estimated_one_rep_max,
                )

                RUNNER_VERSION = "fixture"
                EVIDENCE_GUIDE_VERSION = "2026-12-14-training-only-v2"


                def read_evidence_guide(path):
                    text = Path(path).read_text(encoding="utf-8").strip()
                    if EVIDENCE_GUIDE_VERSION not in text:
                        raise SystemExit("staged evidence guide version mismatch")
                    return text


                def publish_spool(*args, **kwargs):
                    raise NotImplementedError


                def validate_model_output(*args, **kwargs):
                    raise NotImplementedError


                def validate_spool(*args, **kwargs):
                    raise NotImplementedError


                def build_model_input_bundle(*args, **kwargs):
                    raise NotImplementedError


                def main() -> int:
                    # Contract marker validated by manage_daily_briefing.sh.
                    codex_home = Path(os.environ["WORKOUT_CODEX_HOME"])
                    if "--doctor" not in sys.argv:
                        return 0
                    release = Path(os.environ["WORKOUT_RELEASE_ROOT"]).resolve()
                    auth = codex_home / "auth.json"
                    evidence = {
                        "release": release.joinpath("release-version.txt").read_text().strip(),
                        "hasCompanionRoot": "WORKOUT_OURA_ROOT" in os.environ,
                        "codexEntries": sorted(item.name for item in codex_home.iterdir()),
                        "codexHomeMode": stat.S_IMODE(codex_home.stat().st_mode),
                        "authMode": stat.S_IMODE(auth.stat().st_mode),
                    }
                    log = os.environ.get("FAKE_DOCTOR_LOG")
                    if log:
                        with Path(log).open("a", encoding="utf-8") as handle:
                            handle.write(json.dumps(evidence, sort_keys=True) + "\\n")
                    started = os.environ.get("FAKE_DOCTOR_STARTED")
                    if started:
                        Path(started).write_text(str(os.getpid()), encoding="utf-8")
                    delay = float(os.environ.get("FAKE_DOCTOR_SLEEP_SECONDS", "0"))
                    if delay:
                        time.sleep(delay)
                    valid = (
                        evidence["codexEntries"] == ["auth.json"]
                        and evidence["codexHomeMode"] == 0o700
                        and evidence["authMode"] == 0o600
                    )
                    if not valid or os.environ.get("FAKE_DOCTOR_FAIL") == "1":
                        return 78
                    print(json.dumps({"ok": True, **evidence}, sort_keys=True))
                    return 0


                if __name__ == "__main__":
                    raise SystemExit(main())
                """
            ),
            encoding="utf-8",
        )
        (self.automation / "codex_daily_briefing_prompt.md").write_text(
            "# Fixture prompt\n", encoding="utf-8"
        )
        # The shared evidence guide ships with every release and the installer
        # checks that the staged copy declares the version the code expects.
        (self.automation / "evidence_guide.md").write_text(
            "# Fixture guide\n\nGuide version `"
            + EVIDENCE_GUIDE_VERSION
            + "`.\n",
            encoding="utf-8",
        )
        (self.automation / "codex_daily_briefing_output_schema.json").write_text(
            json.dumps({"type": "object"}) + "\n", encoding="utf-8"
        )
        (self.automation / "release-version.txt").write_text("ignored\n", encoding="utf-8")

    def _set_release_version(self, version: str) -> None:
        wrapper = self.automation / "run_codex_daily_briefing.sh"
        # The manager copies a deliberately small release set, so the doctor
        # reads this marker from the runner's sibling file created by the test.
        original = wrapper.read_text(encoding="utf-8")
        if "release-version.txt" not in original:
            original = original.replace(
                'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"\n',
                'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"\n'
                'printf "%s\\n" "' + version + '" > "$SCRIPT_DIR/release-version.txt"\n',
            )
        else:
            lines = [line for line in original.splitlines() if "release-version.txt" not in line]
            lines.insert(3, 'printf "%s\\n" "' + version + '" > "$SCRIPT_DIR/release-version.txt"')
            original = "\n".join(lines) + "\n"
        wrapper.write_text(original, encoding="utf-8")
        wrapper.chmod(0o700)

    def _write_fake_launchctl(self) -> Path:
        binary = self.base / "fake-launchctl"
        binary.write_text(
            textwrap.dedent(
                """\
                #!/usr/bin/env python3
                from __future__ import annotations

                import json
                import fcntl
                import os
                import plistlib
                import sys
                from pathlib import Path


                state = Path(os.environ["FAKE_LAUNCHCTL_STATE"])
                state.mkdir(parents=True, exist_ok=True)
                log = Path(os.environ["FAKE_LAUNCHCTL_LOG"])
                with log.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(sys.argv[1:]) + "\\n")

                command = sys.argv[1]
                if command == "print":
                    label = sys.argv[2].rsplit("/", 1)[-1]
                    raise SystemExit(0 if state.joinpath("loaded-" + label).exists() else 113)
                if command == "print-disabled":
                    values = []
                    for marker in sorted(state.glob("disabled-*")):
                        values.append(f'    "{marker.name[9:]}" => true')
                    for marker in sorted(state.glob("enabled-override-*")):
                        values.append(f'    "{marker.name[17:]}" => false')
                    print("disabled services = {\\n" + "\\n".join(values) + "\\n}")
                    raise SystemExit(0)
                if command == "bootout":
                    if len(sys.argv) < 4 or sys.argv[2] != "--wait":
                        raise SystemExit(64)
                    label = sys.argv[-1].rsplit("/", 1)[-1]
                    state.joinpath("loaded-" + label).unlink(missing_ok=True)
                    raise SystemExit(0)
                if command == "enable":
                    label = sys.argv[2].rsplit("/", 1)[-1]
                    state.joinpath("disabled-" + label).unlink(missing_ok=True)
                    state.joinpath("enabled-override-" + label).touch()
                    raise SystemExit(0)
                if command == "disable":
                    label = sys.argv[2].rsplit("/", 1)[-1]
                    state.joinpath("enabled-override-" + label).unlink(missing_ok=True)
                    state.joinpath("disabled-" + label).touch()
                    raise SystemExit(0)
                if command == "kickstart":
                    lock = Path(os.environ["FAKE_RUNNER_LOCK"]).open("a+")
                    try:
                        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    except BlockingIOError:
                        raise SystemExit(67)
                    finally:
                        lock.close()
                    raise SystemExit(0)
                if command == "bootstrap":
                    plist_path = Path(sys.argv[3])
                    with plist_path.open("rb") as handle:
                        label = plistlib.load(handle)["Label"]
                    if (
                        label == "com.workout-tracker.codex-daily-briefing"
                        and os.environ.get("FAKE_ASSERT_DAILY_BOOTSTRAP_LOCKED") == "1"
                    ):
                        lock = Path(os.environ["FAKE_RUNNER_LOCK"]).open("a+")
                        try:
                            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                        except BlockingIOError:
                            pass
                        else:
                            raise SystemExit(66)
                        finally:
                            lock.close()
                    if os.environ.get("FAKE_FAIL_BOOTSTRAP_ALWAYS_LABEL") == label:
                        raise SystemExit(6)
                    failure = os.environ.get("FAKE_FAIL_BOOTSTRAP_ONCE_LABEL")
                    marker = state / ("failed-bootstrap-" + label)
                    if failure == label and not marker.exists():
                        marker.touch()
                        raise SystemExit(5)
                    state.joinpath("loaded-" + label).touch()
                    raise SystemExit(0)
                raise SystemExit(64)
                """
            ),
            encoding="utf-8",
        )
        binary.chmod(0o700)
        return binary

    def _write_fake_mv(self) -> Path:
        binary = self.base / "fake-mv"
        binary.write_text(
            textwrap.dedent(
                """\
                #!/usr/bin/env python3
                from __future__ import annotations

                import os
                import sys
                from pathlib import Path


                source = sys.argv[1]
                pattern = os.environ.get("FAKE_MV_FAIL_SOURCE", "")
                marker = Path(os.environ["FAKE_LAUNCHCTL_STATE"]) / "failed-mv-once"
                if pattern and pattern in source and not marker.exists():
                    marker.touch()
                    raise SystemExit(9)
                os.execv("/bin/mv", ["/bin/mv", *sys.argv[1:]])
                """
            ),
            encoding="utf-8",
        )
        binary.chmod(0o700)
        return binary

    def _environment(self, **updates: str) -> dict[str, str]:
        env = os.environ.copy()
        for name in (
            "WORKOUT_OURA_ROOT",
            "FAKE_DOCTOR_FAIL",
            "FAKE_DOCTOR_SLEEP_SECONDS",
            "FAKE_DOCTOR_STARTED",
            "FAKE_FAIL_BOOTSTRAP_ONCE_LABEL",
            "FAKE_FAIL_BOOTSTRAP_ALWAYS_LABEL",
            "FAKE_MV_FAIL_SOURCE",
        ):
            env.pop(name, None)
        env.update(
            {
                "HOME": str(self.home),
                "CODEX_HOME": str(self.home / ".codex"),
                "WORKOUT_CODEX_AUTH_SOURCE": str(self.home / ".codex" / "auth.json"),
                "WORKOUT_AUTOMATION_RUNTIME": str(self.runtime),
                "WORKOUT_LAUNCHCTL": str(self.fake_launchctl),
                "WORKOUT_MV": str(self.fake_mv),
                "WORKOUT_INSTALL_LOCK_TIMEOUT_SECONDS": "1",
                "FAKE_LAUNCHCTL_STATE": str(self.launchctl_state),
                "FAKE_LAUNCHCTL_LOG": str(self.launchctl_log),
                "FAKE_DOCTOR_LOG": str(self.doctor_log),
                "FAKE_ASSERT_DAILY_BOOTSTRAP_LOCKED": "1",
                "FAKE_RUNNER_LOCK": str(self.runtime / "state" / "runner.lock"),
                "LC_ALL": "C",
            }
        )
        env.update(updates)
        return env

    def _run_manager(
        self, command: str = "update", *, env_updates: dict[str, str] | None = None
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["/bin/bash", str(self.automation / "manage_daily_briefing.sh"), command],
            cwd=self.project,
            env=self._environment(**(env_updates or {})),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=20,
            check=False,
        )

    def _install(self, version: str = "v1") -> subprocess.CompletedProcess[str]:
        self._set_release_version(version)
        result = self._run_manager("install")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def _loaded(self, label: str) -> bool:
        return (self.launchctl_state / f"loaded-{label}").exists()

    def _live_fingerprint(self) -> dict[str, object]:
        agents = self.home / "Library" / "LaunchAgents"
        return {
            "current": os.readlink(self.runtime / "current"),
            "dailyPlist": (agents / f"{DAILY_LABEL}.plist").read_bytes(),
            "awakePlist": (agents / f"{AWAKE_LABEL}.plist").read_bytes(),
            "codexHomeIdentity": (self.runtime / "codex-home").stat().st_ino,
            "auth": (self.runtime / "codex-home" / "auth.json").read_bytes(),
            "credential": (self.runtime / "credentials.env").read_bytes(),
            "releases": sorted(path.name for path in (self.runtime / "releases").iterdir()),
            "rollbackBundles": sorted(
                path.name for path in (self.runtime / "rollback-bundles").iterdir()
            ),
        }

    def _assert_agents_loaded(self) -> None:
        self.assertTrue(self._loaded(DAILY_LABEL))
        self.assertTrue(self._loaded(AWAKE_LABEL))

    def _clear_launchctl_log(self) -> None:
        self.launchctl_log.unlink(missing_ok=True)

    def _launchctl_calls(self) -> list[list[str]]:
        if not self.launchctl_log.exists():
            return []
        return [json.loads(line) for line in self.launchctl_log.read_text().splitlines()]

    def test_module_list_matches_the_real_supervisor_package(self) -> None:
        # The installer stages an explicit file list. If the real package gains
        # or loses a module without that list changing, a release would either
        # ship a partial package or refuse to install; catch it here instead.
        package = SOURCE_AUTOMATION / "briefing"
        actual = sorted(path.name for path in package.glob("*.py"))
        self.assertEqual(sorted(self.BRIEFING_MODULES), actual)

        manager = (SOURCE_AUTOMATION / "manage_daily_briefing.sh").read_text(
            encoding="utf-8"
        )
        for name in actual:
            self.assertIn(f"\n  {name}\n", manager, f"{name} is not staged")

    def test_release_stages_every_supervisor_module(self) -> None:
        self._install("v1")
        release = (self.runtime / "current").resolve()
        for name in self.BRIEFING_MODULES:
            self.assertTrue(
                (release / "briefing" / name).is_file(),
                f"briefing/{name} was not staged",
            )
        self.assertTrue(
            (release / "shared_fixtures" / "calculations.json").is_file()
        )
        # Byte-compiled caches would make the immutable release directory
        # mutable after the switch.
        self.assertFalse((release / "__pycache__").exists())
        self.assertFalse((release / "briefing" / "__pycache__").exists())

    def test_update_refuses_when_a_supervisor_module_is_missing(self) -> None:
        self._install("v1")
        live_before = os.readlink(self.runtime / "current")
        (self.automation / "briefing" / "publishing.py").unlink()
        self._set_release_version("v2")

        result = self._run_manager("update")

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("briefing/publishing.py", result.stdout + result.stderr)
        # The live installation must be untouched by a refused release.
        self.assertEqual(os.readlink(self.runtime / "current"), live_before)

    def test_update_refuses_a_release_whose_entrypoint_cannot_import(self) -> None:
        self._install("v1")
        live_before = os.readlink(self.runtime / "current")
        (self.automation / "briefing" / "measurement.py").write_text(
            "raise ImportError('fixture module is broken')\n", encoding="utf-8"
        )
        self._set_release_version("v2")

        result = self._run_manager("update")

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(os.readlink(self.runtime / "current"), live_before)

    def test_successful_update_retains_rollback_bundle(self) -> None:
        self._install("v1")
        old_current = os.readlink(self.runtime / "current")
        agents = self.home / "Library" / "LaunchAgents"
        old_daily = (agents / f"{DAILY_LABEL}.plist").read_bytes()
        old_awake = (agents / f"{AWAKE_LABEL}.plist").read_bytes()

        self._set_release_version("v2")
        self._clear_launchctl_log()

        result = self._run_manager()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        new_current = os.readlink(self.runtime / "current")
        self.assertNotEqual(new_current, old_current)
        self.assertTrue(Path(old_current).is_dir())
        codex_home = self.runtime / "codex-home"
        self.assertEqual([item.name for item in codex_home.iterdir()], ["auth.json"])
        self.assertEqual(stat.S_IMODE(codex_home.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((codex_home / "auth.json").stat().st_mode), 0o600)

        with (agents / f"{DAILY_LABEL}.plist").open("rb") as handle:
            daily_plist = plistlib.load(handle)
        schedule = [
            (entry["Hour"], entry["Minute"])
            for entry in daily_plist["StartCalendarInterval"]
        ]
        self.assertEqual(
            schedule,
            [(10, 30), (11, 0), (12, 0), (15, 0), (16, 0), (18, 0), (21, 0)],
        )
        self.assertEqual(
            daily_plist["EnvironmentVariables"]["WORKOUT_CODEX_HOME"],
            str(codex_home),
        )
        self.assertEqual(
            daily_plist["EnvironmentVariables"]["WORKOUT_CODEX_MODEL"],
            "gpt-6-astra",
        )

        release_id = Path(new_current).name
        bundle = self.runtime / "rollback-bundles" / release_id
        metadata = json.loads((bundle / "metadata.json").read_text(encoding="utf-8"))
        self.assertEqual(metadata["previous"]["release"]["target"], old_current)
        self.assertEqual(metadata["bundleVersion"], 2)
        self.assertNotIn("ouraRelease", metadata["previous"])
        self.assertNotIn("ouraRelease", metadata["replacement"])
        self.assertNotIn("WORKOUT_OURA_ROOT", daily_plist["EnvironmentVariables"])
        self.assertEqual(list(self.runtime.glob("oura*")), [])
        self.assertEqual((bundle / "daily.plist").read_bytes(), old_daily)
        self.assertEqual((bundle / "awake.plist").read_bytes(), old_awake)
        self.assertEqual(stat.S_IMODE(bundle.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((bundle / "metadata.json").stat().st_mode), 0o600)
        self.assertEqual(len(list((self.runtime / "releases").iterdir())), 2)
        self.assertEqual(len(list((self.runtime / "rollback-bundles").iterdir())), 2)

        bootouts = [call for call in self._launchctl_calls() if call[0] == "bootout"]
        self.assertEqual(len(bootouts), 2)
        self.assertTrue(all(call[1] == "--wait" for call in bootouts))
        doctor = json.loads(self.doctor_log.read_text().splitlines()[-1])
        self.assertEqual(doctor["release"], "v2")
        self.assertFalse(doctor["hasCompanionRoot"])
        self.assertEqual(doctor["codexEntries"], ["auth.json"])
        self.assertTrue(
            any(call[0] == "kickstart" for call in self._launchctl_calls()),
            "successful install should kickstart once runner.lock is released",
        )
        self._assert_agents_loaded()

    def test_held_runner_lock_times_out_without_touching_live_state(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._set_release_version("v2")
        self._clear_launchctl_log()
        lock_path = self.runtime / "state" / "runner.lock"
        holder = subprocess.Popen(
            [
                sys.executable,
                "-c",
                (
                    "import fcntl, pathlib, sys, time; "
                    "h=pathlib.Path(sys.argv[1]).open('a+'); "
                    "fcntl.flock(h.fileno(), fcntl.LOCK_EX); "
                    "print('ready', flush=True); time.sleep(30)"
                ),
                str(lock_path),
            ],
            text=True,
            stdout=subprocess.PIPE,
        )
        self.addCleanup(lambda: holder.poll() is None and holder.kill())
        assert holder.stdout
        self.assertEqual(holder.stdout.readline().strip(), "ready")
        try:
            result = self._run_manager(
                env_updates={"WORKOUT_INSTALL_LOCK_TIMEOUT_SECONDS": "0.2"}
            )
        finally:
            holder.terminate()
            holder.wait(timeout=5)
            holder.stdout.close()
        self.assertEqual(result.returncode, 75, result.stdout + result.stderr)
        self.assertIn("update refused", result.stderr)
        self.assertEqual(self._live_fingerprint(), before)
        self.assertEqual(self._launchctl_calls(), [])
        self._assert_agents_loaded()

    def test_sigterm_interrupts_initial_lock_waiter_without_stranding_it(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._clear_launchctl_log()
        lock_path = self.runtime / "state" / "runner.lock"
        holder = subprocess.Popen(
            [
                sys.executable,
                "-c",
                (
                    "import fcntl, pathlib, sys, time; "
                    "h=pathlib.Path(sys.argv[1]).open('a+'); "
                    "fcntl.flock(h.fileno(), fcntl.LOCK_EX); "
                    "print('ready', flush=True); time.sleep(30)"
                ),
                str(lock_path),
            ],
            text=True,
            stdout=subprocess.PIPE,
        )
        self.addCleanup(lambda: holder.poll() is None and holder.kill())
        assert holder.stdout
        self.assertEqual(holder.stdout.readline().strip(), "ready")
        manager = subprocess.Popen(
            ["/bin/bash", str(self.automation / "manage_daily_briefing.sh"), "update"],
            cwd=self.project,
            env=self._environment(WORKOUT_INSTALL_LOCK_TIMEOUT_SECONDS="30"),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.addCleanup(lambda: manager.poll() is None and manager.kill())
        time.sleep(0.2)
        manager.send_signal(signal.SIGTERM)
        stdout, stderr = manager.communicate(timeout=10)
        self.assertNotEqual(manager.returncode, 0, stdout + stderr)
        holder.terminate()
        holder.wait(timeout=5)
        holder.stdout.close()
        with lock_path.open("a+") as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        self.assertEqual(self._live_fingerprint(), before)
        self.assertEqual(self._launchctl_calls(), [])

    def test_update_and_rollback_leave_existing_companion_data_alone(self) -> None:
        self._install()
        # Simulate an older installation. The companion has no valid source,
        # credentials or database, and should never be read, copied or moved.
        release = self.runtime / "oura-releases" / "previous"
        release.mkdir(parents=True)
        live = self.runtime / "oura-codex-health"
        live.symlink_to(release)
        data = self.runtime / "oura-mutable"
        data.mkdir()
        marker = data / "independent.txt"
        marker.write_text("preserve me", encoding="utf-8")
        marker.chmod(0o640)
        original = marker.stat()

        for fail in (False, True):
            with self.subTest(rollback=fail):
                result = self._run_manager(
                    env_updates={"FAKE_DOCTOR_FAIL": "1" if fail else "0"}
                )
                self.assertEqual(result.returncode == 0, not fail, result.stderr)
                self.assertEqual(os.readlink(live), str(release))
                self.assertEqual(list(release.parent.iterdir()), [release])
                self.assertEqual(marker.read_text(), "preserve me")
                self.assertEqual(marker.stat().st_ino, original.st_ino)
                self.assertEqual(marker.stat().st_mode, original.st_mode)
                self._assert_agents_loaded()

    def test_failed_first_install_preserves_unmanaged_directory(self) -> None:
        legacy = self.runtime / "oura-codex-health"
        legacy.mkdir(parents=True)
        original = legacy.stat()
        self._set_release_version("v2")
        result = self._run_manager("install", env_updates={"FAKE_DOCTOR_FAIL": "1"})

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("restoring the previous installation", result.stderr)
        self.assertFalse(legacy.is_symlink())
        self.assertEqual(legacy.stat().st_ino, original.st_ino)
        self.assertFalse((self.runtime / "current").exists())
        self.assertEqual(list((self.runtime / "releases").iterdir()), [])
        self.assertEqual(list((self.runtime / "rollback-bundles").iterdir()), [])
        self.assertFalse(self._loaded(DAILY_LABEL))
        self.assertFalse(self._loaded(AWAKE_LABEL))

    def test_interrupted_legacy_update_keeps_backups_and_stops_before_reload(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._clear_launchctl_log()
        transaction = self.runtime / ".install-20261130T120000-1234"
        backup = transaction / "backup" / "oura-mutable"
        backup.mkdir(parents=True)
        marker = backup / "important.txt"
        marker.write_text("retained", encoding="utf-8")
        for has_metadata in (False, True):
            with self.subTest(metadata=has_metadata):
                if has_metadata:
                    (transaction / "transaction.json").write_text(
                        json.dumps({"transactionVersion": 1, "phase": "switching"})
                    )
                result = self._run_manager()
                self.assertEqual(result.returncode, 74, result.stdout + result.stderr)
                self.assertIn("previous installer", result.stderr)
                self.assertEqual(marker.read_text(), "retained")
                self.assertEqual(self._live_fingerprint(), before)
                self.assertEqual(self._launchctl_calls(), [])
                self._assert_agents_loaded()

    def test_doctor_failure_rolls_back_links_plists_bundles_and_agents(self) -> None:
        self._install()
        # An upgrade may replace an older agent that passed a companion path.
        # A failed update must restore the entire previous agent configuration.
        plist = self.home / "Library" / "LaunchAgents" / f"{DAILY_LABEL}.plist"
        previous = plistlib.loads(plist.read_bytes())
        previous["EnvironmentVariables"]["WORKOUT_OURA_ROOT"] = str(
            self.runtime / "oura-codex-health"
        )
        plist.write_bytes(plistlib.dumps(previous))
        before = self._live_fingerprint()
        self._set_release_version("v2")
        self._clear_launchctl_log()

        result = self._run_manager(env_updates={"FAKE_DOCTOR_FAIL": "1"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("restoring the previous installation", result.stderr)
        self.assertEqual(self._live_fingerprint(), before)
        self._assert_agents_loaded()
        bootouts = [call for call in self._launchctl_calls() if call[0] == "bootout"]
        self.assertTrue(bootouts)
        self.assertTrue(all(call[1] == "--wait" for call in bootouts))

    def test_daily_bootstrap_failure_rolls_back_while_lock_remains_held(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._set_release_version("v2")
        self._clear_launchctl_log()

        result = self._run_manager(
            env_updates={"FAKE_FAIL_BOOTSTRAP_ONCE_LABEL": DAILY_LABEL}
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self._live_fingerprint(), before)
        self._assert_agents_loaded()
        self.assertTrue(
            (self.launchctl_state / f"failed-bootstrap-{DAILY_LABEL}").exists()
        )

    def test_failed_move_of_codex_home_never_deletes_the_original(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._set_release_version("v2")

        result = self._run_manager(
            env_updates={"FAKE_MV_FAIL_SOURCE": str(self.runtime / "codex-home")}
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self._live_fingerprint(), before)
        self.assertEqual(list(self.runtime.glob(".install-*")), [])
        self._assert_agents_loaded()

    def test_disabled_overrides_are_restored_after_failed_update(self) -> None:
        self._install()
        (self.launchctl_state / f"disabled-{DAILY_LABEL}").touch()
        (self.launchctl_state / f"disabled-{AWAKE_LABEL}").touch()
        before = self._live_fingerprint()
        self._set_release_version("v2")

        result = self._run_manager(env_updates={"FAKE_DOCTOR_FAIL": "1"})
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self._live_fingerprint(), before)
        self.assertTrue((self.launchctl_state / f"disabled-{DAILY_LABEL}").exists())
        self.assertTrue((self.launchctl_state / f"disabled-{AWAKE_LABEL}").exists())
        self._assert_agents_loaded()

    def test_recovery_failure_is_distinct_retained_and_retried_next_update(self) -> None:
        self._install()
        old_current = os.readlink(self.runtime / "current")
        self._set_release_version("v2")

        failed = self._run_manager(
            env_updates={
                "FAKE_DOCTOR_FAIL": "1",
                "FAKE_FAIL_BOOTSTRAP_ALWAYS_LABEL": AWAKE_LABEL,
            }
        )
        self.assertEqual(failed.returncode, 74, failed.stdout + failed.stderr)
        self.assertIn("transaction retained", failed.stderr)
        transactions = list(self.runtime.glob(".install-*"))
        self.assertEqual(len(transactions), 1)
        state = json.loads(
            (transactions[0] / "transaction.json").read_text(encoding="utf-8")
        )
        self.assertIn(state["phase"], {"switched", "validated"})
        self.assertEqual(state["transactionVersion"], 2)
        self.assertNotIn("ouraRelease", state["new"])
        self.assertNotIn("oura", state["old"])
        self.assertNotIn("mutablePresent", state["old"])
        self.assertNotIn("mutableIdentity", state["old"])
        self.assertEqual(os.readlink(self.runtime / "current"), old_current)

        recovered = self._run_manager()
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        self.assertIn("Recovering interrupted daily automation transaction", recovered.stderr)
        self.assertEqual(list(self.runtime.glob(".install-*")), [])
        self.assertEqual(
            (self.runtime / "current" / "release-version.txt").read_text().strip(),
            "v2",
        )
        self._assert_agents_loaded()

    def test_sigterm_during_doctor_rolls_back_instead_of_exiting_successfully(self) -> None:
        self._install()
        before = self._live_fingerprint()
        self._set_release_version("v2")
        self._clear_launchctl_log()
        started = self.base / "doctor-started"
        process = subprocess.Popen(
            ["/bin/bash", str(self.automation / "manage_daily_briefing.sh"), "update"],
            cwd=self.project,
            env=self._environment(
                FAKE_DOCTOR_STARTED=str(started), FAKE_DOCTOR_SLEEP_SECONDS="30"
            ),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        self.addCleanup(lambda: process.poll() is None and process.kill())
        deadline = time.monotonic() + 5
        while not started.exists() and process.poll() is None and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertTrue(started.exists(), "manager never reached the staged doctor")
        process.send_signal(signal.SIGTERM)
        stdout, stderr = process.communicate(timeout=20)

        self.assertNotEqual(process.returncode, 0, stdout + stderr)
        self.assertIn("restoring the previous installation", stderr)
        doctor_pid = int(started.read_text(encoding="utf-8"))
        with self.assertRaises(ProcessLookupError):
            os.kill(doctor_pid, 0)
        self.assertEqual(self._live_fingerprint(), before)
        self._assert_agents_loaded()


if __name__ == "__main__":
    unittest.main()
