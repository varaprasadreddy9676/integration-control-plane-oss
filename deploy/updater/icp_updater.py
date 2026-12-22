#!/usr/bin/env python3
"""Host updater for the Integration Control Plane.

Runs on the server (not in a container). The console writes a small request file into the shared
state folder; systemd starts this script when the file changes. The script pulls the new version
from git, rebuilds the Docker stack, checks that it is healthy and rolls back if it is not.
Progress is written to status.json for the console to show.

Standard library only. Commands: run (handle the pending request), check (look for a new
version), seed (record the version that is running now), status (print status.json).
"""
from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

SCRIPT_VERSION = 1
ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
BY_RE = re.compile(r"[^A-Za-z0-9@._+-]")
STEPS = ["fetch", "backup", "files", "build", "restart", "health"]
SKIP_IN_BACKUP = {".env", ".git", "node_modules"}
KEEP_ROLLBACKS = 3
LOG_MAX_BYTES = 200_000
COMMIT_LIST_LIMIT = 30
HEARTBEAT_SECONDS = 30


class UpdateError(Exception):
    """A step failed in a way we can explain in plain words."""


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Config:
    REQUIRED = ("REPO_URL", "APP_DIR", "STATE_DIR")

    def __init__(self, values: dict[str, str]):
        missing = [key for key in self.REQUIRED if not values.get(key)]
        if missing:
            raise UpdateError(f"Updater config is missing: {', '.join(missing)}")
        self.repo_url = values["REPO_URL"]
        self.branch = values.get("BRANCH", "main")
        self.app_dir = Path(values["APP_DIR"])
        self.state_dir = Path(values["STATE_DIR"])
        self.health_url = values.get("HEALTH_URL", "")
        self.health_timeout = int(values.get("HEALTH_TIMEOUT", "240"))
        # Which services "Restart" restarts (space separated). Empty means the whole stack.
        self.restart_services = values.get("RESTART_SERVICES", "").split()
        self.ssh_key = values.get("GIT_SSH_KEY", str(self.state_dir / "deploy_key"))

    @classmethod
    def load(cls, path: str) -> "Config":
        values: dict[str, str] = {}
        for line in Path(path).read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip('"')
        return cls(values)


class Shell:
    """Runs commands and keeps a log. Tests replace this to avoid touching Docker."""

    def __init__(self, log):
        self.log = log

    def run(self, args, cwd=None, env=None, timeout=600) -> str:
        self.log("$ " + " ".join(args))
        try:
            proc = subprocess.run(args, cwd=cwd, env=env, capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired as error:
            raise UpdateError(f"{args[0]} {args[1] if len(args) > 1 else ''} timed out") from error
        out = (proc.stdout + proc.stderr).decode(errors="replace").strip()
        if out:
            self.log(out[-4000:])
        if proc.returncode != 0:
            raise UpdateError(f"{' '.join(args[:2])} failed (exit {proc.returncode})")
        return proc.stdout.decode(errors="replace")


def parse_request(text: str) -> dict[str, str]:
    values = {}
    for line in text.splitlines():
        if "=" in line:
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip()
    request_id, action, target = values.get("id", ""), values.get("action", ""), values.get("target", "")
    if not ID_RE.match(request_id):
        raise UpdateError("Request has no valid id")
    if action not in ("check", "apply", "restart"):
        raise UpdateError("Request action must be check, apply or restart")
    if target and not SHA_RE.match(target):
        raise UpdateError("Request target is not a full commit id")
    return {"id": request_id, "action": action, "target": target, "by": BY_RE.sub("", values.get("by", ""))[:80]}


class Updater:
    def __init__(self, config: Config, shell_factory=Shell, sleep=time.sleep, http_ok=None):
        self.cfg = config
        self.sleep = sleep
        self.state_dir = config.state_dir
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.shell = shell_factory(self._log)
        self.http_ok = http_ok or self._http_ok
        self.status: dict = self._load_json("status.json") or {}
        self._status_lock = threading.Lock()
        self._beating = threading.Event()

    # ----- files -----
    def _path(self, name: str) -> Path:
        return self.state_dir / name

    def _load_json(self, name: str):
        try:
            return json.loads(self._path(name).read_text())
        except (OSError, ValueError):
            return None

    def _atomic_write(self, name: str, text: str):
        tmp = self._path(name + ".tmp")
        tmp.write_text(text)
        os.chmod(tmp, 0o644)
        os.replace(tmp, self._path(name))

    def _log(self, line: str):
        log = self._path("update.log")
        try:
            if log.exists() and log.stat().st_size > LOG_MAX_BYTES:
                log.write_text(log.read_text()[-LOG_MAX_BYTES // 2:])
            with log.open("a") as handle:
                handle.write(f"{utc_now()} {line}\n")
        except OSError:
            pass

    def _save_status(self, **changes):
        with self._status_lock:
            self.status.update(changes)
            self.status["heartbeatAt"] = utc_now()
            self.status["updaterVersion"] = SCRIPT_VERSION
            self.status["branch"] = self.cfg.branch
            self._atomic_write("status.json", json.dumps(self.status, indent=2))

    def _start_heartbeat(self):
        """A long build writes nothing for minutes; this tells the console we are still alive."""
        self._beating.clear()

        def beat():
            while not self._beating.wait(HEARTBEAT_SECONDS):
                self._save_status()

        threading.Thread(target=beat, daemon=True).start()

    def _stop_heartbeat(self):
        self._beating.set()

    def _set_step(self, name: str, state: str):
        steps = [s for s in self.status.get("steps", []) if s["name"] != name]
        steps.append({"name": name, "status": state, "at": utc_now()})
        steps.sort(key=lambda s: STEPS.index(s["name"]) if s["name"] in STEPS else 99)
        self._save_status(step=name, steps=steps)

    # ----- git -----
    @property
    def _repo(self) -> Path:
        return self._path("repo.git")

    def _git_env(self):
        env = dict(os.environ)
        env["GIT_SSH_COMMAND"] = (
            f"ssh -i {self.cfg.ssh_key} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new"
        )
        env["GIT_TERMINAL_PROMPT"] = "0"
        return env

    def _git(self, *args) -> str:
        try:
            return self.shell.run(["git", "--git-dir", str(self._repo), *args], env=self._git_env(), timeout=600)
        except UpdateError as error:
            raise UpdateError(f"git {args[0]} failed: see update.log") from error

    def fetch(self):
        if not self._repo.exists():
            self.shell.run(["git", "init", "--bare", "-q", str(self._repo)])
            self._git("remote", "add", "origin", self.cfg.repo_url)
        else:
            self._git("remote", "set-url", "origin", self.cfg.repo_url)
        self._git("fetch", "--prune", "origin", f"+refs/heads/{self.cfg.branch}:refs/heads/{self.cfg.branch}")

    def _describe(self, sha: str):
        out = self._git("log", "-1", "--format=%H%x1f%s%x1f%cI", sha).strip().split("\x1f")
        return {"sha": out[0], "subject": out[1], "date": out[2]}

    def _has_commit(self, sha: str) -> bool:
        try:
            self._git("cat-file", "-e", f"{sha}^{{commit}}")
            return True
        except UpdateError:
            return False

    def _current_sha(self):
        try:
            sha = (self.cfg.app_dir / ".deployed-sha").read_text().strip()
        except OSError:
            return None
        return sha if SHA_RE.match(sha) else None

    def _describe_current(self):
        sha = self._current_sha()
        if sha and self._has_commit(sha):
            return self._describe(sha)
        return {"sha": sha, "subject": None, "date": None} if sha else None

    def _compare(self):
        latest = self._describe(f"refs/heads/{self.cfg.branch}")
        current = self._describe_current()
        behind, commits = None, []
        if current and current["sha"] == latest["sha"]:
            behind = 0
        elif current and current["subject"] is not None:
            behind = int(self._git("rev-list", "--count", f"{current['sha']}..{latest['sha']}").strip())
            rows = self._git("log", f"-n{COMMIT_LIST_LIMIT}", "--format=%H%x1f%s%x1f%cI", f"{current['sha']}..{latest['sha']}")
            commits = [dict(zip(("sha", "subject", "date"), row.split("\x1f"))) for row in rows.splitlines() if row]
        return current, latest, behind, commits

    def _publish_versions(self):
        current, latest, behind, commits = self._compare()
        self._save_status(current=current, latest=latest, behind=behind, commits=commits, checkedAt=utc_now())
        return current, latest, behind

    # ----- actions -----
    def check(self):
        self._save_status(state="checking", step="fetch", steps=[], error=None, message="Looking for a new version")
        try:
            self.fetch()
            self._publish_versions()
            self._save_status(state="idle", step=None, message=None, checkError=None)
        except UpdateError as error:
            self._log(f"Check failed: {error}")
            self._save_status(state="idle", step=None, message=None, checkError=str(error))

    def apply(self, target: str, request_id: str):
        started = utc_now()
        self._save_status(state="applying", requestId=request_id, action="apply", startedAt=started, finishedAt=None,
                          steps=[], error=None, message="Update started")
        rollback = None
        try:
            self._set_step("fetch", "running")
            self.fetch()
            _, latest, behind = self._publish_versions()
            target = target or latest["sha"]
            if not self._is_on_branch(target):
                raise UpdateError("That version is not on the update branch, so it was not installed")
            self._set_step("fetch", "done")
            if self._current_sha() == target:
                self._finish("succeeded", "Already running that version")
                return
            self._set_step("backup", "running")
            rollback = self._backup()
            self._set_step("backup", "done")
            self._set_step("files", "running")
            self._extract(target)
            self._set_step("files", "done")
            self._set_step("build", "running")
            self.shell.run(["docker", "compose", "up", "-d", "--build"], cwd=self.cfg.app_dir, timeout=3600)
            self._set_step("build", "done")
            self._set_step("health", "running")
            self._wait_healthy()
            self._set_step("health", "done")
            (self.cfg.app_dir / ".deployed-sha").write_text(target + "\n")
            self._self_update()
            self._prune_rollbacks()
            self._prune_build_cache()
            self._publish_versions()
            self._finish("succeeded", "Update installed and healthy")
        except UpdateError as error:
            self._fail(str(error), rollback)
        except Exception as error:  # never leave the screen stuck on "applying"
            self._fail(f"Unexpected error: {error}", rollback)

    def _prune_build_cache(self):
        """Every build leaves gigabytes of Docker build cache. Left alone it fills the disk, the health check fails
        and no update can be installed. Only the cache is removed: images, containers and volumes are not touched.
        A failure here never fails an update that is already installed and healthy."""
        try:
            self.shell.run(["docker", "builder", "prune", "-f"], cwd=self.cfg.app_dir, timeout=900)
        except Exception as error:
            self._log(f"Build cache cleanup failed (the update is fine): {error}")

    def restart(self, request_id: str):
        """Restart the gateway and wait until it is healthy. Files and versions are not touched, so there is nothing to roll back."""
        self._save_status(state="restarting", requestId=request_id, action="restart", startedAt=utc_now(), finishedAt=None,
                          steps=[], error=None, message="Restarting the gateway")
        try:
            self._set_step("restart", "running")
            self.shell.run(["docker", "compose", "restart", *self.cfg.restart_services, "--timeout", "30"],
                           cwd=self.cfg.app_dir, timeout=600)
            self._set_step("restart", "done")
            self._set_step("health", "running")
            self._wait_healthy()
            self._set_step("health", "done")
            self._finish("succeeded", "Restarted and healthy")
        except Exception as error:  # UpdateError or anything else: never leave the screen stuck on "restarting"
            self._log(f"RESTART FAILED: {error}")
            self._set_step(self.status.get("step") or "restart", "failed")
            self._finish("failed", "The restart did not finish cleanly: check the server", str(error))

    def _is_on_branch(self, sha: str) -> bool:
        if not self._has_commit(sha):
            return False
        try:
            self._git("merge-base", "--is-ancestor", sha, f"refs/heads/{self.cfg.branch}")
            return True
        except UpdateError:
            return False

    # ----- apply steps -----
    def _compose_images(self):
        raw = self.shell.run(["docker", "compose", "config", "--format", "json"], cwd=self.cfg.app_dir)
        services = json.loads(raw).get("services", {})
        return sorted({svc["image"] for svc in services.values() if svc.get("build") and svc.get("image")})

    @staticmethod
    def _repo_of(image: str) -> str:
        head, _, tail = image.rpartition("/")
        return (head + "/" if head else "") + tail.split(":")[0]

    def _backup(self):
        root = self._path("rollback")
        root.mkdir(exist_ok=True)
        stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        archive = root / f"code-{stamp}.tgz"
        with tarfile.open(archive, "w:gz") as tar:
            for entry in sorted(self.cfg.app_dir.iterdir()):
                if entry.name not in SKIP_IN_BACKUP:
                    tar.add(entry, arcname=entry.name, filter=lambda info: None if any(
                        part in SKIP_IN_BACKUP for part in Path(info.name).parts) else info)
        images = []
        for image in self._compose_images():
            try:
                self.shell.run(["docker", "tag", image, f"{self._repo_of(image)}:rollback"])
                images.append(image)
            except UpdateError:
                self._log(f"No existing image to keep for {image}")
        meta = {"archive": archive.name, "images": images, "sha": self._current_sha()}
        (root / "latest.json").write_text(json.dumps(meta))
        return meta

    def _extract(self, sha: str):
        with tempfile.TemporaryDirectory() as tmp:
            tar_path = Path(tmp) / "release.tar"
            self._git("archive", "--format=tar", "-o", str(tar_path), sha)
            self._safe_extract(tar_path, self.cfg.app_dir)

    @staticmethod
    def _safe_extract(tar_path: Path, dest: Path):
        base = dest.resolve()
        with tarfile.open(tar_path) as tar:
            for member in tar.getmembers():
                target = (dest / member.name).resolve()
                if member.name.startswith("/") or base not in (target, *target.parents):
                    raise UpdateError("Release archive contains an unsafe path")
                if member.issym() or member.islnk():
                    link = (target.parent / member.linkname).resolve() if member.issym() else (dest / member.linkname).resolve()
                    if base not in (link, *link.parents):
                        raise UpdateError("Release archive contains an unsafe link")
            extra = {"filter": "fully_trusted"} if hasattr(tarfile, "fully_trusted_filter") else {}
            tar.extractall(dest, members=tar.getmembers(), **extra)

    def _wait_healthy(self):
        deadline = time.monotonic() + self.cfg.health_timeout
        reason = "not checked"
        while True:
            ok, reason = self._stack_healthy()
            if ok:
                return
            if time.monotonic() >= deadline:
                raise UpdateError(f"The stack was not healthy after {self.cfg.health_timeout} seconds: {reason}")
            self._save_status(message=f"Waiting for the gateway to be healthy ({reason})")
            self.sleep(5)

    def _stack_healthy(self):
        raw = self.shell.run(["docker", "compose", "ps", "--all", "--format", "json"], cwd=self.cfg.app_dir).strip()
        rows = json.loads(raw) if raw.startswith("[") else [json.loads(line) for line in raw.splitlines() if line]
        for row in rows:
            state, health = row.get("State", ""), row.get("Health", "")
            if state == "exited" and row.get("ExitCode", 0) == 0:
                continue
            if state != "running" or health not in ("", "healthy"):
                return False, f"{row.get('Service')} is {state}{'/' + health if health else ''}"
        if self.cfg.health_url and not self.http_ok(self.cfg.health_url):
            return False, "the health address does not answer yet"
        return True, "healthy"

    @staticmethod
    def _http_ok(url: str) -> bool:
        try:
            with urllib.request.urlopen(url, timeout=5) as response:
                return response.status == 200
        except Exception:
            return False

    def _self_update(self):
        new = self.cfg.app_dir / "deploy" / "updater" / "icp_updater.py"
        installed = self._path("bin") / "icp_updater.py"
        if new.exists() and installed.exists() and new.read_bytes() != installed.read_bytes():
            shutil.copyfile(new, installed.with_suffix(".new"))
            os.replace(installed.with_suffix(".new"), installed)
            self._log("Updater script updated to the new version")

    def _prune_rollbacks(self):
        archives = sorted(self._path("rollback").glob("code-*.tgz"))
        for old in archives[:-KEEP_ROLLBACKS]:
            old.unlink(missing_ok=True)

    # ----- failure and rollback -----
    def _finish(self, state: str, message: str, error=None):
        self._save_status(state=state, step=None, message=message, error=error, finishedAt=utc_now())

    def _fail(self, error: str, rollback):
        self._log(f"FAILED: {error}")
        if not rollback:
            self._finish("failed", "The update did not start, nothing was changed", error)
            return
        try:
            self._set_step(self.status.get("step") or "health", "failed")
            self._save_status(message="Update failed, going back to the previous version")
            self._rollback(rollback)
            self._publish_versions()
            self._finish("rolled_back", "The update failed and the previous version is running again", error)
        except Exception as rollback_error:
            self._finish("failed", "The update failed AND going back failed: check the server now",
                         f"{error}; rollback: {rollback_error}")

    def _rollback(self, meta: dict):
        archive = self._path("rollback") / meta["archive"]
        self._safe_extract(archive, self.cfg.app_dir)
        for image in meta["images"]:
            self.shell.run(["docker", "tag", f"{self._repo_of(image)}:rollback", image])
        self.shell.run(["docker", "compose", "up", "-d", "--no-build", "--force-recreate"], cwd=self.cfg.app_dir, timeout=1800)
        self._wait_healthy()

    # ----- entry points -----
    def run_pending(self):
        try:
            request = parse_request(self._path("request.txt").read_text())
        except (OSError, UpdateError) as error:
            self._log(f"No usable request: {error}")
            return
        if self.status.get("requestId") == request["id"] and self.status.get("state") not in (None, "checking", "applying", "restarting"):
            return  # already handled (the file did not change since)
        self._log(f"Request {request['id']} ({request['action']}) from {request['by'] or 'unknown'}")
        self._save_status(requestId=request["id"], action=request["action"])
        if request["action"] == "check":
            self.check()
        elif request["action"] == "restart":
            self.restart(request["id"])
        else:
            self.apply(request["target"], request["id"])

    def seed(self, sha: str):
        if not SHA_RE.match(sha):
            raise UpdateError("--sha must be a full 40-character commit id")
        (self.cfg.app_dir / ".deployed-sha").write_text(sha + "\n")
        self._save_status(state="idle", message="Updater installed")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["run", "check", "seed", "status"])
    parser.add_argument("--config", required=True)
    parser.add_argument("--sha")
    args = parser.parse_args(argv)
    config = Config.load(args.config)
    config.state_dir.mkdir(parents=True, exist_ok=True)
    with open(config.state_dir / "lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Another update is running; exiting")
            return 0
        updater = Updater(config)
        updater._start_heartbeat()
        try:
            if args.command == "run":
                updater.run_pending()
            elif args.command == "check":
                updater.check()
            elif args.command == "seed":
                updater.seed(args.sha or "")
            else:
                print(json.dumps(updater.status, indent=2))
        except UpdateError as error:
            print(f"Error: {error}", file=sys.stderr)
            return 1
        finally:
            updater._stop_heartbeat()
    return 0


if __name__ == "__main__":
    sys.exit(main())
