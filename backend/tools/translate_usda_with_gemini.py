"""Batch-translate USDA catalog names to natural Russian and Ukrainian via Gemini API.

Produces a resumable progress JSON and an import-ready JSON containing all
translated items. Never prints or logs API keys.

Usage (local):
    python -m tools.translate_usda_with_gemini \
        --input usda_source.json \
        --output usda_verified.json \
        --env-file ../.env \
        --model gemini-2.5-flash-lite \
        --batch-size 80 \
        --workers 5
"""

from __future__ import annotations

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import time
from typing import Any

import httpx

SYSTEM_INSTRUCTION = """You translate USDA food catalog names into natural, concise Russian (ru) and Ukrainian (uk) for a mobile calorie-tracking app.

Rules:
- Return ONLY a valid JSON array. Each object must have exactly keys: "id", "ru", "uk".
- Return exactly one object for every input ID. Keep IDs unchanged as strings.
- Use natural, everyday Russian and Ukrainian food terminology that users actually search for.
- Preserve every essential food detail: product identity, subtype, cut, fat %, preparation/cooking state (raw/boiled/baked/fried/canned/dried/frozen), salt/sugar qualifiers, and brand names (e.g. McDonald's, KFC, Quaker, Nestle, Coca-Cola).
- Remove bureaucratic USDA grading/trimming noise such as "separable lean and fat", "trimmed to 0 inch fat", "trimmed to 1/8 inch fat", "all grades", "choice", "select", "prime", "regular pack", "drained solids", "commercially prepared", "NFS", "USDA", "Grade A", "NS as to...".
- Never leave untranslated common English words like "oven", "melons", "sugars", "granulated", "flavor", "links", "grain", "bird", "domesticated", "condiments", "creamer", "filled", "based", "reduced calorie".
- Do NOT confuse distinct foods (e.g., grape tomatoes != cherry tomatoes, cottage cheese != hard cheese, ground beef != lamb).
- Never invent or drop kcal/nutrient qualifiers (e.g., keep "1%", "2%", "обезжиренное/знежирене", "без соли/без солі", "в масле/в олії", "в воде/у воді").
- Keep translations concise, readable, properly declined, and under 160 characters.
- Capitalize the first letter of each translation.
"""

_PROGRESS_LOCK = threading.Lock()
_STATS_LOCK = threading.Lock()


def _load_key_from_env_file(path: Path) -> str:
    if not path.is_file():
        return ""
    found: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        key = k.strip()
        val = v.strip().strip('"').strip("'")
        if key in {"GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"} and val:
            found[key] = val
    for candidate in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"):
        if candidate in found:
            return found[candidate]
    return ""


def _resolve_api_key(env_file: Path | None) -> str:
    for var in ("GEMINI_API_KEY", "GOOGLE_API_KEY", "gemini"):
        val = os.getenv(var, "").strip()
        if val:
            return val
    if env_file is not None:
        return _load_key_from_env_file(env_file)
    return ""


def _write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp_name = tempfile.mkstemp(
        prefix=path.name + ".", suffix=".tmp", dir=path.parent
    )
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as out:
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.write("\n")
        os.replace(temp_name, path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def _parse_response(text: str, expected_ids: set[str]) -> dict[str, dict[str, str]]:
    cleaned = text.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", cleaned, re.I | re.S)
    if fenced:
        cleaned = fenced.group(1)
    payload = json.loads(cleaned)
    if not isinstance(payload, list):
        raise ValueError("response is not a JSON array")

    result: dict[str, dict[str, str]] = {}
    for row in payload:
        if not isinstance(row, dict):
            raise ValueError("response contains non-object row")
        row_id = str(row.get("id", ""))
        if row_id not in expected_ids or row_id in result:
            raise ValueError(f"unexpected or duplicate id: {row_id!r}")
        ru = str(row.get("ru", "")).strip()
        uk = str(row.get("uk", "")).strip()
        if not ru or not uk or len(ru) > 200 or len(uk) > 200:
            raise ValueError(f"empty or overlong translation for id {row_id!r}")
        result[row_id] = {"ru": ru, "uk": uk}

    missing = expected_ids - result.keys()
    if missing:
        raise ValueError(f"missing {len(missing)} ids")
    return result


def _call_gemini(
    api_key: str,
    model: str,
    rows: list[dict[str, str]],
    *,
    timeout: int,
    max_retries: int = 5,
) -> tuple[dict[str, dict[str, str]], int, int]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "system_instruction": {"parts": [{"text": SYSTEM_INSTRUCTION}]},
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": json.dumps(
                            [{"id": r["id"], "name": r["name"]} for r in rows],
                            ensure_ascii=False,
                        )
                    }
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "id": {"type": "STRING"},
                        "ru": {"type": "STRING"},
                        "uk": {"type": "STRING"},
                    },
                    "required": ["id", "ru", "uk"],
                },
            },
        },
    }
    expected_ids = {r["id"] for r in rows}

    last_error: Exception | None = None
    for attempt in range(1, max_retries + 1):
        try:
            response = httpx.post(
                url,
                headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                json=payload,
                timeout=timeout,
            )
            if response.status_code in {429, 500, 502, 503, 504}:
                wait_s = min(30.0, 2.0 ** attempt)
                retry_after = response.headers.get("retry-after")
                if retry_after:
                    try:
                        wait_s = min(60.0, max(1.0, float(retry_after)))
                    except ValueError:
                        pass
                last_error = RuntimeError(f"HTTP {response.status_code}")
                time.sleep(wait_s)
                continue
            if response.status_code != 200:
                detail = response.text[:400]
                raise RuntimeError(f"Gemini HTTP {response.status_code}: {detail}")

            data = response.json()
            candidates = data.get("candidates") or []
            if not candidates:
                raise ValueError("no candidates returned")
            parts = ((candidates[0].get("content") or {}).get("parts")) or []
            text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
            if not text:
                raise ValueError("empty candidate text")
            parsed = _parse_response(text, expected_ids)
            usage = data.get("usageMetadata") or {}
            in_tok = int(usage.get("promptTokenCount") or 0)
            out_tok = int(usage.get("candidatesTokenCount") or 0)
            return parsed, in_tok, out_tok
        except (httpx.HTTPError, ValueError, RuntimeError) as exc:
            last_error = exc
            # Do not retry auth/bad-request errors.
            if isinstance(exc, RuntimeError) and (
                "HTTP 400" in str(exc)
                or "HTTP 401" in str(exc)
                or "HTTP 403" in str(exc)
                or "HTTP 404" in str(exc)
            ):
                raise
            if attempt < max_retries:
                time.sleep(min(20.0, 1.5 ** attempt))
            continue

    raise RuntimeError(f"batch failed after {max_retries} attempts: {last_error}")


def _translate_resilient(
    api_key: str,
    model: str,
    rows: list[dict[str, str]],
    *,
    timeout: int,
) -> tuple[dict[str, dict[str, str]], int, int]:
    try:
        return _call_gemini(api_key, model, rows, timeout=timeout)
    except Exception as exc:
        if len(rows) <= 1 or any(code in str(exc) for code in ("HTTP 400", "HTTP 401", "HTTP 403", "HTTP 404")):
            raise
        mid = len(rows) // 2
        print(f"Splitting batch of {len(rows)} after error: {exc}", file=sys.stderr, flush=True)
        r1, i1, o1 = _translate_resilient(api_key, model, rows[:mid], timeout=timeout)
        r2, i2, o2 = _translate_resilient(api_key, model, rows[mid:], timeout=timeout)
        r1.update(r2)
        return r1, i1 + i2, o1 + o2


def _load_progress(path: Path) -> dict[str, dict[str, str]]:
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        return {}
    valid: dict[str, dict[str, str]] = {}
    for name, value in data.items():
        if isinstance(value, dict) and value.get("ru") and value.get("uk"):
            valid[name] = {"ru": str(value["ru"]), "uk": str(value["uk"])}
    return valid


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="JSON list of {source_id, name}")
    parser.add_argument("--output", type=Path, required=True, help="Output import JSON")
    parser.add_argument("--progress", type=Path, default=None, help="Resumable progress JSON")
    parser.add_argument("--env-file", type=Path, default=None, help="Optional .env file to read key from")
    parser.add_argument("--model", default="gemini-3.5-flash-lite")
    parser.add_argument("--batch-size", type=int, default=80)
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--timeout", type=int, default=90)
    parser.add_argument("--max-batches", type=int, default=0, help="Limit new batches for smoke test")
    args = parser.parse_args(argv)

    api_key = _resolve_api_key(args.env_file)
    if not api_key:
        print("ERROR: No Gemini API key found in env or --env-file", file=sys.stderr)
        return 1

    raw_items = json.loads(args.input.read_text(encoding="utf-8-sig"))
    if not isinstance(raw_items, list):
        print("ERROR: --input must be a JSON array", file=sys.stderr)
        return 1

    ids_by_name: dict[str, list[str]] = {}
    for item in raw_items:
        source_id = str(item.get("source_id") or "").strip()
        name = str(item.get("name") or "").strip()
        if source_id and name:
            ids_by_name.setdefault(name, []).append(source_id)

    unique_rows = [{"id": str(idx), "name": name} for idx, name in enumerate(ids_by_name, start=1)]
    progress_path = args.progress or args.output.with_suffix(".progress.json")
    translated = _load_progress(progress_path)

    pending = [row for row in unique_rows if row["name"] not in translated]
    batches = [
        pending[start : start + args.batch_size]
        for start in range(0, len(pending), args.batch_size)
    ]
    if args.max_batches > 0:
        batches = batches[: args.max_batches]

    print(
        f"model={args.model} unique={len(unique_rows)} already_done={len(unique_rows) - len(pending)} "
        f"pending={len(pending)} batches_to_run={len(batches)} workers={args.workers}",
        flush=True,
    )

    total_in = 0
    total_out = 0
    done_batches = 0
    failed_batches = 0
    t0 = time.monotonic()

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        active = {}
        idx = 0
        while idx < len(batches) or active:
            while idx < len(batches) and len(active) < args.workers:
                batch = batches[idx]
                fut = pool.submit(
                    _translate_resilient, api_key, args.model, batch, timeout=args.timeout
                )
                active[fut] = batch
                idx += 1
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for fut in done:
                batch = active.pop(fut)
                try:
                    result, in_tok, out_tok = fut.result()
                except Exception as exc:
                    failed_batches += 1
                    print(f"FAILED batch ({len(batch)} items): {exc}", file=sys.stderr, flush=True)
                    if any(code in str(exc) for code in ("HTTP 400", "HTTP 401", "HTTP 403", "HTTP 404")):
                        return 1
                    continue
                with _PROGRESS_LOCK:
                    for row in batch:
                        val = result.get(row["id"])
                        if val:
                            translated[row["name"]] = val
                    _write_json_atomic(progress_path, translated)
                with _STATS_LOCK:
                    total_in += in_tok
                    total_out += out_tok
                    done_batches += 1
                if done_batches % 5 == 0 or done_batches == len(batches):
                    elapsed = time.monotonic() - t0
                    print(
                        f"batch={done_batches}/{len(batches)} translated={len(translated)}/{len(unique_rows)} "
                        f"in_tok={total_in} out_tok={total_out} elapsed={elapsed:.1f}s",
                        flush=True,
                    )

    # Build final import JSON
    records: list[dict[str, Any]] = []
    for name, source_ids in ids_by_name.items():
        vals = translated.get(name)
        if not vals:
            continue
        for source_id in source_ids:
            records.append({
                "source_id": source_id,
                "ru": vals["ru"],
                "uk": vals["uk"],
            })
    _write_json_atomic(args.output, records)
    missing = len(unique_rows) - len(translated)
    est_cost = (total_in / 1_000_000.0) * 0.10 + (total_out / 1_000_000.0) * 0.40
    print(
        f"DONE records={len(records)} missing={missing} failed_batches={failed_batches} "
        f"in_tok={total_in} out_tok={total_out} est_cost_usd=${est_cost:.4f} output={args.output}",
        flush=True,
    )
    return 0 if missing == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
