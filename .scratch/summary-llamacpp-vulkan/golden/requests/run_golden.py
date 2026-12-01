#!/usr/bin/env python3
"""Golden-set runner (ticket 05): pipes generate requests into a llama-helper
binary over its stdio JSON protocol and captures text, timing and stderr.

Per transcript: pass-1 request (requests/<name>.pass1.json), then — exactly
like the app for non-English transcripts (processor.rs:506-529) — an English
normalization request built from the cleaned pass-1 markdown
(build_requests.build_normalize_request). The English transcript takes
FinalLanguageAction::ReturnEnglish (processor.rs:100-111), so pass-1 is final.

clean_llm_markdown_detailed (processor.rs:22-49) is replicated for the text
fed into the second pass and stored as the .md artifacts.

Usage: run_golden.py <engine-label> <binary> <requests_dir> <out_dir> [--only=name] [extra_env...]
"""
import json
import os
import re
import select
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from build_requests import build_normalize_request  # noqa: E402

GENERATION_TIMEOUT = 1800  # seconds per request (CPU 2B model can take minutes)
NON_ENGLISH = {"ru-standup-short", "ru-planning-medium", "de-workshop-long"}

THINK_ENVELOPE = re.compile(r"(?is)<think(?:ing)?(?:\s+[^>]*)?>.*?</think(?:ing)?\s*>")
FENCE_PREFIXES = ("```markdown\n", "```\n", "```markdown\r\n", "```\r\n")


def clean_llm_markdown(raw: str) -> str:
    visible = THINK_ENVELOPE.sub("", raw).strip()
    for prefix in FENCE_PREFIXES:
        if visible.startswith(prefix) and visible.endswith("```"):
            return visible[len(prefix):-3].strip()
    return visible


def read_line(proc: subprocess.Popen, deadline: float) -> str:
    fd = proc.stdout.fileno()
    buf = b""
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("sidecar response timeout")
        ready, _, _ = select.select([fd], [], [], min(remaining, 5.0))
        if not ready:
            if proc.poll() is not None:
                raise RuntimeError(f"sidecar exited early: {proc.returncode}")
            continue
        chunk = os.read(fd, 1 << 20)
        if not chunk:
            raise RuntimeError("sidecar closed stdout")
        buf += chunk
        if b"\n" in buf:
            line, rest = buf.split(b"\n", 1)
            if rest:
                raise RuntimeError(f"unexpected extra stdout bytes: {rest[:100]!r}")
            return line.decode("utf-8")


def generate(proc: subprocess.Popen, request: dict) -> tuple[str, float]:
    started = time.monotonic()
    proc.stdin.write(json.dumps(request, ensure_ascii=False).encode("utf-8") + b"\n")
    proc.stdin.flush()
    line = read_line(proc, started + GENERATION_TIMEOUT)
    elapsed = time.monotonic() - started
    response = json.loads(line)
    if response.get("type") != "response":
        raise RuntimeError(f"unexpected response: {line[:500]}")
    if response.get("error"):
        raise RuntimeError(f"generation error: {response['error']}")
    return response["text"], elapsed


def speed_from_stderr(stderr_text: str) -> list[str]:
    return [ln.strip() for ln in stderr_text.splitlines()
            if "Speed" in ln or "tok/s" in ln or "Generation Statistics" in ln]


def main() -> None:
    engine, binary, requests_dir, out_dir = sys.argv[1], sys.argv[2], Path(sys.argv[3]), Path(sys.argv[4])
    args = sys.argv[5:]
    only = next((a.split("=", 1)[1] for a in args if a.startswith("--only=")), None)
    pass1_only = "--pass1-only" in args
    extra_env = dict(kv.split("=", 1) for kv in args
                     if not kv.startswith("--only=") and kv != "--pass1-only")
    out_dir.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env.update(extra_env)
    stderr_path = out_dir / f"_sidecar.{engine}.stderr.log"
    stderr_file = open(stderr_path, "w", encoding="utf-8")
    proc = subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=stderr_file, env=env)
    meta_all = {"engine": engine, "binary": binary, "extra_env": extra_env, "runs": {}}
    try:
        for req_path in sorted(requests_dir.glob("*.pass1.json")):
            name = req_path.name[: -len(".pass1.json")]
            if only and name != only:
                continue
            request = json.loads(req_path.read_text(encoding="utf-8"))
            run_meta = {}

            raw, elapsed = generate(proc, request)
            pass1 = clean_llm_markdown(raw)
            (out_dir / f"{name}.{engine}.pass1.raw.txt").write_text(raw, encoding="utf-8")
            (out_dir / f"{name}.{engine}.pass1.md").write_text(pass1 + "\n", encoding="utf-8")
            run_meta["pass1"] = {"wall_s": round(elapsed, 2), "chars": len(pass1)}
            print(f"[{engine}] {name} pass1: {elapsed:.1f}s, {len(pass1)} chars", flush=True)

            if name in NON_ENGLISH and not pass1_only:
                norm_req = build_normalize_request(pass1, request["model_path"])
                (out_dir / f"{name}.{engine}.normalize.request.json").write_text(
                    json.dumps(norm_req, ensure_ascii=False), encoding="utf-8")
                raw2, elapsed2 = generate(proc, norm_req)
                final = clean_llm_markdown(raw2)
                (out_dir / f"{name}.{engine}.normalize.raw.txt").write_text(raw2, encoding="utf-8")
                run_meta["normalize"] = {"wall_s": round(elapsed2, 2), "chars": len(final)}
                print(f"[{engine}] {name} normalize: {elapsed2:.1f}s, {len(final)} chars", flush=True)
            else:
                final = pass1
            (out_dir / f"{name}.{engine}.final.md").write_text(final + "\n", encoding="utf-8")
            meta_all["runs"][name] = run_meta
    finally:
        try:
            proc.stdin.write(b'{"type":"shutdown"}\n')
            proc.stdin.flush()
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
        stderr_file.close()

    stderr_text = stderr_path.read_text(encoding="utf-8", errors="replace")
    meta_all["speed_lines"] = speed_from_stderr(stderr_text)
    (out_dir / f"_meta.{engine}.json").write_text(
        json.dumps(meta_all, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[{engine}] done; stderr -> {stderr_path}")


if __name__ == "__main__":
    main()
