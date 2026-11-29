#!/usr/bin/env python3
"""Build and exercise isolated local Workers using fresh temporary D1/R2 state."""

from pathlib import Path
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time


def listening(port: int) -> bool:
    with socket.socket() as connection:
        connection.settimeout(1)
        return connection.connect_ex(("127.0.0.1", port)) == 0


def main() -> int:
    project = Path(__file__).resolve().parents[1]
    if any(listening(port) for port in (8787, 8788, 9229, 9230)):
        print(json.dumps({"status": "failed", "code": "local_test_ports_in_use"}))
        return 1
    environment = dict(os.environ, WRANGLER_SEND_METRICS="false")
    subprocess.run(["npm", "run", "build:ui"], cwd=project, env=environment, check=True, timeout=120)
    processes: list[subprocess.Popen] = []
    logs = []
    with tempfile.TemporaryDirectory(prefix="santa-local-smoke-") as temporary:
        command = ["node", "node_modules/wrangler/bin/wrangler.js"]
        subprocess.run(command + ["d1", "migrations", "apply", "ORDER_DB", "--local", "--config", "wrangler.jsonc", "--persist-to", temporary],
                       cwd=project, env=environment, stdin=subprocess.DEVNULL, check=True, timeout=120)
        try:
            for name, config, port, inspector in [("adult", "wrangler.jsonc", 8787, 9229), ("viewer", "wrangler.viewer.jsonc", 8788, 9230)]:
                output = open(Path(temporary) / f"{name}.log", "w", encoding="utf-8")
                logs.append(output)
                processes.append(subprocess.Popen(command + ["dev", "--local", "--config", config, "--port", str(port),
                    "--ip", "127.0.0.1", "--inspector-port", str(inspector), "--persist-to", temporary],
                    cwd=project, env=environment, stdout=output, stderr=subprocess.STDOUT, start_new_session=True))
            for _ in range(60):
                if all(listening(port) for port in (8787, 8788)):
                    break
                if any(process.poll() is not None for process in processes):
                    print(json.dumps({"status": "failed", "code": "local_worker_start_failed"}))
                    return 1
                time.sleep(0.5)
            else:
                print(json.dumps({"status": "failed", "code": "local_worker_start_timeout"}))
                return 1
            time.sleep(1)
            return subprocess.run([sys.executable, "scripts/smoke-local-http.py"], cwd=project, env=environment, timeout=240).returncode
        finally:
            for process in processes:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGTERM)
            for process in processes:
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=3)
            for output in logs:
                output.close()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, subprocess.SubprocessError):
        print(json.dumps({"status": "failed", "code": "local_smoke_setup_failed"}))
        raise SystemExit(1)
