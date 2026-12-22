"""Tests for the host updater. Real git and files; Docker is faked.

Run: python3 -m unittest deploy/updater/test_icp_updater.py   (from the repo root)
"""
import fcntl
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import icp_updater as up  # noqa: E402


def git(cwd, *args):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t")
    return subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout.strip()


class FakeDocker:
    """Records docker commands. The stack is 'healthy' when app.txt is not 'broken'."""

    def __init__(self, app_dir):
        self.app_dir = Path(app_dir)
        self.calls = []

    def handle(self, args):
        self.calls.append(args)
        if args[:3] == ["docker", "compose", "config"]:
            return json.dumps({"services": {"backend": {"build": {"context": "."}, "image": "img-backend:icp"}, "mongodb": {"image": "mongo:9"}}})
        if args[:3] == ["docker", "compose", "ps"]:
            broken = (self.app_dir / "app.txt").read_text().strip() == "broken"
            return json.dumps({"Service": "backend", "State": "restarting" if broken else "running", "Health": "" if broken else "healthy"})
        return ""

    def ran(self, *needles):
        return any(all(n in call for n in needles) for call in self.calls)


class UpdaterCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.origin, self.app, self.state = root / "origin", root / "app", root / "state"
        self.origin.mkdir()
        self.app.mkdir()
        git(self.origin, "init", "-q", "-b", "main")
        self.c1 = self.commit("v1", "first")
        self.c2 = self.commit("v2", "second change")
        # the server runs c1: files from c1, .env that must never be touched
        self.extract(self.c1, self.app)
        (self.app / ".env").write_text("SECRET=keep-me\n")
        (self.app / ".deployed-sha").write_text(self.c1 + "\n")
        self.docker = FakeDocker(self.app)
        self.cfg = up.Config({"REPO_URL": str(self.origin), "BRANCH": "main", "APP_DIR": str(self.app),
                              "STATE_DIR": str(self.state), "HEALTH_TIMEOUT": "0"})
        self.updater = self.make_updater()

    def tearDown(self):
        self.tmp.cleanup()

    def commit(self, content, message):
        (self.origin / "app.txt").write_text(content + "\n")
        git(self.origin, "add", "-A")
        git(self.origin, "commit", "-q", "-m", message)
        return git(self.origin, "rev-parse", "HEAD")

    def extract(self, sha, dest):
        data = subprocess.run(["git", "archive", "--format=tar", sha], cwd=self.origin, check=True, capture_output=True).stdout
        tarfile.open(fileobj=io.BytesIO(data)).extractall(dest, filter="fully_trusted")

    def make_updater(self):
        docker = self.docker

        class Shell(up.Shell):
            def run(self_inner, args, cwd=None, env=None, timeout=600):
                if args[0] == "docker":
                    self_inner.log("$ " + " ".join(args))
                    return docker.handle(args)
                return super().run(args, cwd=cwd, env=env, timeout=timeout)

        return up.Updater(self.cfg, shell_factory=Shell, sleep=lambda _s: None, http_ok=lambda _u: True)

    def request(self, action="apply", rid="req-00001", target=""):
        (self.state / "request.txt").write_text(f"id={rid}\naction={action}\ntarget={target}\nby=admin@example.com\n")

    def status(self):
        return json.loads((self.state / "status.json").read_text())

    def app_text(self):
        return (self.app / "app.txt").read_text().strip()


class CheckTests(UpdaterCase):
    def test_check_reports_what_is_new(self):
        self.updater.check()
        status = self.status()
        self.assertEqual(status["state"], "idle")
        self.assertEqual(status["current"]["sha"], self.c1)
        self.assertEqual(status["latest"]["sha"], self.c2)
        self.assertEqual(status["behind"], 1)
        self.assertEqual(status["commits"][0]["subject"], "second change")

    def test_check_failure_is_reported_and_not_left_stuck(self):
        self.cfg.repo_url = str(self.origin / "does-not-exist")
        self.updater.check()
        status = self.status()
        self.assertEqual(status["state"], "idle")
        self.assertIn("fetch", status["checkError"])

    def test_up_to_date_shows_zero_behind(self):
        (self.app / ".deployed-sha").write_text(self.c2 + "\n")
        self.updater.check()
        self.assertEqual(self.status()["behind"], 0)


class ApplyTests(UpdaterCase):
    def test_apply_installs_new_files_and_keeps_env(self):
        self.request()
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "succeeded", status)
        self.assertEqual(self.app_text(), "v2")
        self.assertEqual((self.app / ".env").read_text(), "SECRET=keep-me\n")
        self.assertEqual((self.app / ".deployed-sha").read_text().strip(), self.c2)
        self.assertEqual([s["status"] for s in status["steps"]], ["done"] * 5)
        self.assertTrue(self.docker.ran("up", "--build"))
        self.assertTrue(list((self.state / "rollback").glob("code-*.tgz")))
        self.assertEqual(status["behind"], 0)

    def test_unhealthy_update_rolls_back(self):
        self.commit("broken", "bad change")
        self.request()
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "rolled_back", status)
        self.assertEqual(self.app_text(), "v1")  # back to what was running before
        self.assertEqual((self.app / ".deployed-sha").read_text().strip(), self.c1)
        self.assertIn("healthy", status["error"])
        self.assertTrue(self.docker.ran("up", "--no-build", "--force-recreate"))
        self.assertTrue(self.docker.ran("docker", "tag", "img-backend:rollback", "img-backend:icp"))
        self.assertEqual((self.app / ".env").read_text(), "SECRET=keep-me\n")
        failed = [s["name"] for s in status["steps"] if s["status"] == "failed"]
        self.assertEqual(failed, ["health"])

    def test_target_not_on_branch_is_refused_and_nothing_changes(self):
        self.request(target="0" * 40)
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "failed")
        self.assertIn("not on the update branch", status["error"])
        self.assertEqual(self.app_text(), "v1")
        self.assertFalse(self.docker.ran("--build"))

    def test_already_current_does_nothing(self):
        (self.app / ".deployed-sha").write_text(self.c2 + "\n")
        self.request()
        self.updater.run_pending()
        self.assertEqual(self.status()["state"], "succeeded")
        self.assertFalse(self.docker.ran("--build"))

    def test_fetch_failure_changes_nothing(self):
        self.cfg.repo_url = str(self.origin / "does-not-exist")
        self.request()
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "failed")
        self.assertIn("nothing was changed", status["message"])
        self.assertEqual(self.app_text(), "v1")

    def test_same_request_is_not_run_twice(self):
        self.request()
        self.updater.run_pending()
        self.commit("v3", "third")
        self.make_updater().run_pending()  # request file unchanged
        self.assertEqual(self.app_text(), "v2")

    def test_old_rollback_archives_are_pruned(self):
        roll = self.state / "rollback"
        roll.mkdir(parents=True)
        for i in range(6):
            (roll / f"code-2026010{i}T000000Z.tgz").write_bytes(b"x")
        self.request()
        self.updater.run_pending()
        self.assertEqual(len(list(roll.glob("code-*.tgz"))), up.KEEP_ROLLBACKS)


    def test_successful_update_clears_the_docker_build_cache(self):
        # Every build leaves gigabytes of cache; a full disk makes the health check fail and blocks updates.
        self.request()
        self.updater.run_pending()
        self.assertEqual(self.status()["state"], "succeeded")
        self.assertTrue(self.docker.ran("docker", "builder", "prune", "-f"))

    def test_a_failed_cache_cleanup_does_not_fail_the_update(self):
        real = self.docker.handle

        def handle(args):
            if args[:3] == ["docker", "builder", "prune"]:
                raise up.UpdateError("docker builder prune failed")
            return real(args)

        self.docker.handle = handle
        self.request()
        self.updater.run_pending()
        self.assertEqual(self.status()["state"], "succeeded", self.status())
        self.assertEqual(self.app_text(), "v2")

    def test_a_rolled_back_update_keeps_the_cache(self):
        self.commit("broken", "bad change")
        self.request()
        self.updater.run_pending()
        self.assertEqual(self.status()["state"], "rolled_back")
        self.assertFalse(self.docker.ran("docker", "builder", "prune"))

class RestartTests(UpdaterCase):
    def test_restart_restarts_only_the_listed_services_and_waits_for_health(self):
        self.cfg.restart_services = ["backend", "stage-runner"]
        self.request(action="restart")
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "succeeded", status)
        self.assertEqual(status["action"], "restart")
        self.assertEqual(status["message"], "Restarted and healthy")
        self.assertEqual([(s["name"], s["status"]) for s in status["steps"]], [("restart", "done"), ("health", "done")])
        self.assertTrue(self.docker.ran("docker", "compose", "restart", "backend", "stage-runner"))
        self.assertFalse(self.docker.ran("--build"))

    def test_restart_without_a_list_restarts_the_whole_stack(self):
        self.request(action="restart")
        self.updater.run_pending()
        restart = [c for c in self.docker.calls if c[:3] == ["docker", "compose", "restart"]]
        self.assertEqual(len(restart), 1)
        self.assertEqual(restart[0][-2:], ["--timeout", "30"])

    def test_restart_never_changes_files_or_the_running_version(self):
        self.request(action="restart")
        self.updater.run_pending()
        self.assertEqual(self.app_text(), "v1")
        self.assertEqual((self.app / ".deployed-sha").read_text().strip(), self.c1)
        self.assertFalse((self.state / "rollback").exists())

    def test_restart_that_does_not_become_healthy_is_reported_without_a_rollback(self):
        (self.app / "app.txt").write_text("broken\n")  # the fake stack reports unhealthy
        self.request(action="restart")
        self.updater.run_pending()
        status = self.status()
        self.assertEqual(status["state"], "failed")
        self.assertIn("healthy", status["error"])
        self.assertEqual([s["name"] for s in status["steps"] if s["status"] == "failed"], ["health"])
        self.assertFalse(self.docker.ran("--no-build", "--force-recreate"))

    def test_restart_request_is_valid_and_not_run_twice(self):
        self.assertEqual(up.parse_request("id=req-00001\naction=restart\n")["action"], "restart")
        self.request(action="restart")
        self.updater.run_pending()
        calls = len(self.docker.calls)
        self.make_updater().run_pending()
        self.assertEqual(len(self.docker.calls), calls)


class RequestAndSafetyTests(UpdaterCase):
    def test_bad_requests_are_ignored(self):
        for text in ("id=short\naction=apply\n", "id=req-00001\naction=rm -rf\n", "id=req-00001\naction=apply\ntarget=main\n"):
            (self.state / "request.txt").write_text(text)
            self.updater.run_pending()
        self.assertFalse(self.docker.ran("--build"))
        self.assertEqual(self.app_text(), "v1")

    def test_parse_request_cleans_the_requester(self):
        parsed = up.parse_request("id=req-00001\naction=check\nby=a b;rm -rf /@x.com\n")
        self.assertEqual(parsed["by"], "abrm-rf@x.com")

    def test_unsafe_archive_paths_are_rejected(self):
        bad = Path(self.tmp.name) / "bad.tar"
        with tarfile.open(bad, "w") as tar:
            info = tarfile.TarInfo("../evil.txt")
            info.size = 1
            tar.addfile(info, io.BytesIO(b"x"))
        with self.assertRaises(up.UpdateError):
            up.Updater._safe_extract(bad, self.app)
        self.assertFalse((Path(self.tmp.name) / "evil.txt").exists())

    def test_unsafe_symlink_is_rejected(self):
        bad = Path(self.tmp.name) / "bad2.tar"
        with tarfile.open(bad, "w") as tar:
            info = tarfile.TarInfo("link")
            info.type = tarfile.SYMTYPE
            info.linkname = "../../etc/passwd"
            tar.addfile(info)
        with self.assertRaises(up.UpdateError):
            up.Updater._safe_extract(bad, self.app)

    def test_second_updater_does_not_run_while_one_holds_the_lock(self):
        cfg_file = Path(self.tmp.name) / "updater.conf"
        cfg_file.write_text(f"REPO_URL={self.origin}\nAPP_DIR={self.app}\nSTATE_DIR={self.state}\n")
        self.state.mkdir(exist_ok=True)
        with open(self.state / "lock", "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            self.assertEqual(up.main(["status", "--config", str(cfg_file)]), 0)
        self.assertFalse((self.state / "status.json").exists())


class SeedTests(UpdaterCase):
    def test_seed_records_running_version(self):
        self.updater.seed(self.c2)
        self.assertEqual((self.app / ".deployed-sha").read_text().strip(), self.c2)
        with self.assertRaises(up.UpdateError):
            self.updater.seed("abc")


if __name__ == "__main__":
    unittest.main()
