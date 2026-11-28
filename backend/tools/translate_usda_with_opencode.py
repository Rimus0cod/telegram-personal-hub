"""Translate USDA catalog names with an already-authenticated OpenCode CLI.

The generated rows are machine translations and remain pending review. This
tool never touches nutrient values or the production database.
"""

from __future__ import annotations

import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


SYSTEM_GUIDANCE = """You translate USDA food names for a nutrition catalog.
Return only a JSON array. Each object must have exactly the keys id, ru, uk.
Translate naturally and precisely; preserve every food identity, subtype,
cut, ingredient, cooking state, fat percentage, and enrichment qualifier.
Never replace a specific food with a related food: grape tomatoes are not
cherry tomatoes; ground beef is not lamb; cottage cheese is not hard cheese.
Do not invent ingredients or omit details. Use normal Russian and Ukrainian
food terminology. If a term has no reliable equivalent, use a faithful
transliteration rather than guessing. Return exactly one object for every ID.
"""


def _extract_text(stdout: str) -> str:
    """Collect OpenCode's NDJSON text events into one model response."""
    text_parts: list[str] = []
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        part = event.get("part") or {}
        if event.get("type") == "text" and isinstance(part.get("text"), str):
            text_parts.append(part["text"])
    if text_parts:
        return "".join(text_parts).strip()
    # Also accept plain text output for older CLI versions.
    return stdout.strip()


def _parse_response(response: str, expected_ids: set[str]) -> dict[str, dict[str, str]]:
    text = response.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, re.IGNORECASE | re.DOTALL)
    if fenced:
        text = fenced.group(1)
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as error:
        raise ValueError(f"model response is not one JSON document ({error}); start={text[:600]!r}") from error
    if not isinstance(payload, list):
        raise ValueError("model response is not a JSON array")

    result: dict[str, dict[str, str]] = {}
    for row in payload:
        if not isinstance(row, dict):
            raise ValueError("model response contains a non-object row")
        row_id = str(row.get("id", ""))
        if row_id not in expected_ids or row_id in result:
            raise ValueError(f"unexpected or duplicate translation id: {row_id!r}")
        translated = {language: str(row.get(language, "")).strip() for language in ("ru", "uk")}
        if any(not value or len(value) > 200 for value in translated.values()):
            raise ValueError(f"empty or overlong translation for id {row_id}")
        result[row_id] = translated
    missing = expected_ids - result.keys()
    if missing:
        raise ValueError(f"missing {len(missing)} translation ids")
    return result


def translate_batch(
    cli: str, model: str, rows: list[dict[str, str]], *, timeout: int,
) -> dict[str, dict[str, str]]:
    source = [{"id": row["id"], "name": row["name"]} for row in rows]
    prompt = SYSTEM_GUIDANCE + "\nINPUT:\n" + json.dumps(source, ensure_ascii=False)
    completed = subprocess.run(
        [cli, "run", "--archived", "--format", "json", "--model", model, prompt],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        timeout=timeout, check=False,
    )
    if completed.returncode:
        detail = (completed.stderr or completed.stdout).strip()[-1200:]
        raise RuntimeError(f"OpenCode exited {completed.returncode}: {detail}")
    response = _extract_text(completed.stdout)
    return _parse_response(response, {row["id"] for row in rows})


def translate_resilient(
    cli: str, model: str, rows: list[dict[str, str]], *, timeout: int,
) -> dict[str, dict[str, str]]:
    try:
        return translate_batch(cli, model, rows, timeout=timeout)
    except Exception as error:
        if len(rows) == 1:
            raise RuntimeError(f"unable to translate {rows[0]['name']!r}: {error}") from error
        midpoint = len(rows) // 2
        print(f"Retrying failed batch of {len(rows)} as two halves: {error}", file=sys.stderr, flush=True)
        result: dict[str, dict[str, str]] = {}
        for half in (rows[:midpoint], rows[midpoint:]):
            result.update(translate_resilient(cli, model, half, timeout=timeout))
        return result


def _write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as output:
            json.dump(value, output, ensure_ascii=False, indent=2)
            output.write("\n")
        os.replace(temp_name, path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def _catalog_names(catalog: list[dict[str, Any]]) -> tuple[list[dict[str, str]], dict[str, list[str]]]:
    unique: list[dict[str, str]] = []
    ids_by_name: dict[str, list[str]] = {}
    for row in catalog:
        if row.get("source") != "usda":
            continue
        name = str(row.get("name_original") or "").strip()
        if not name:
            name = next(
                (str(item.get("name") or "").strip()
                 for item in row.get("translations", [])
                 if item.get("language") == "en"),
                "",
            )
        source_id = str(row.get("source_id") or "").strip()
        if not name or not source_id:
            continue
        ids_by_name.setdefault(name, []).append(source_id)
    for number, name in enumerate(ids_by_name, start=1):
        unique.append({"id": str(number), "name": name})
    return unique, ids_by_name


def _load_progress(path: Path) -> dict[str, dict[str, str]]:
    if not path.exists():
        return {}
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("progress file must contain an object keyed by source name")
    valid: dict[str, dict[str, str]] = {}
    for name, translations in value.items():
        if isinstance(translations, dict) and translations.get("ru") and translations.get("uk"):
            valid[name] = {"ru": str(translations["ru"]), "uk": str(translations["uk"])}
    return valid


def _import_rows(
    translated_by_name: dict[str, dict[str, str]], ids_by_name: dict[str, list[str]],
) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for name, source_ids in ids_by_name.items():
        values = translated_by_name.get(name)
        if values is None:
            continue
        for source_id in source_ids:
            for language in ("ru", "uk"):
                records.append({
                    "source": "usda",
                    "source_id": source_id,
                    "language": language,
                    "name": values[language],
                    "translation_source": "machine",
                    "translation_status": "machine",
                    "review_status": "pending",
                    "is_primary": False,
                })
    return records


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="USDA bulk JSON source")
    parser.add_argument("--output", type=Path, required=True, help="translation import JSON")
    parser.add_argument("--progress", type=Path, default=None, help="resumable intermediate results")
    parser.add_argument("--opencode", default="opencode", help="OpenCode CLI executable path")
    parser.add_argument("--model", default="opencode-go/deepseek-v4-pro")
    parser.add_argument("--batch-size", type=int, default=80)
    parser.add_argument("--workers", type=int, default=4, help="concurrent OpenCode CLI requests")
    parser.add_argument("--timeout", type=int, default=240)
    parser.add_argument("--max-batches", type=int, default=0, help="translate only N new batches (smoke test)")
    args = parser.parse_args(argv)

    cli = shutil.which(args.opencode) or (args.opencode if Path(args.opencode).is_file() else None)
    if not cli:
        parser.error(f"OpenCode CLI not found: {args.opencode}")
    if args.batch_size < 1 or args.batch_size > 150:
        parser.error("--batch-size must be between 1 and 150")
    if args.workers < 1 or args.workers > 6:
        parser.error("--workers must be between 1 and 6")

    catalog = json.loads(args.input.read_text(encoding="utf-8"))
    if not isinstance(catalog, list):
        parser.error("input catalog must be a JSON array")
    unique_names, ids_by_name = _catalog_names(catalog)
    progress_path = args.progress or args.output.with_suffix(".progress.json")
    translated_by_name = _load_progress(progress_path)
    new_batches = 0
    pending = [row for row in unique_names if row["name"] not in translated_by_name]
    total_batches = (len(pending) + args.batch_size - 1) // args.batch_size
    print(f"unique_names={len(unique_names)} already_done={len(unique_names)-len(pending)} pending={len(pending)}", flush=True)

    batches = [pending[start:start + args.batch_size]
               for start in range(0, len(pending), args.batch_size)]
    if args.max_batches:
        batches = batches[:args.max_batches]
    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        active = {}
        next_batch = 0
        while next_batch < len(batches) or active:
            while next_batch < len(batches) and len(active) < args.workers:
                batch = batches[next_batch]
                future = executor.submit(
                    translate_resilient, cli, args.model, batch, timeout=args.timeout,
                )
                active[future] = batch
                next_batch += 1
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in done:
                batch = active.pop(future)
                try:
                    translated = future.result()
                except Exception as error:
                    print(f"FAILED batch of {len(batch)} names: {error}", file=sys.stderr, flush=True)
                    continue
                for row in batch:
                    values = translated.get(row["id"])
                    if values:
                        translated_by_name[row["name"]] = values
                _write_json_atomic(progress_path, translated_by_name)
                new_batches += 1
                completed = len(unique_names) - sum(
                    row["name"] not in translated_by_name for row in unique_names
                )
                print(f"batch={new_batches}/{len(batches)} translated={completed}/{len(unique_names)}", flush=True)

    import_rows = _import_rows(translated_by_name, ids_by_name)
    _write_json_atomic(args.output, import_rows)
    missing = len(unique_names) - len(translated_by_name)
    print(f"ready_for_import={len(import_rows)} missing_unique_names={missing} output={args.output}", flush=True)
    return 0 if missing == 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
