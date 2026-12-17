#!/usr/bin/env python3
"""Download current Arena leaderboard snapshots and OpenRouter prices."""

from __future__ import annotations

import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

import pyarrow.parquet as pq


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "models.json"
DATASET = "lmarena-ai/leaderboard-dataset"
BENCHMARKS = [
    ("text_style_control", "Text", "Text Arena · style-controlled"),
    ("webdev", "Coding", "Code Arena · web development"),
    ("vision_style_control", "Vision", "Vision Arena · style-controlled"),
    ("search_style_control", "Search", "Search Arena · style-controlled"),
    ("document_style_control", "Documents", "Document Arena · style-controlled"),
    ("agent", "Agent", "Agent Arena · aggregate"),
    ("text_factuality", "Text factuality", "Text Arena · factuality"),
    ("search_factuality", "Search factuality", "Search Arena · factuality"),
    ("agent_bash_reliability", "Agent reliability", "Agent Arena · bash reliability"),
    ("agent_task_outcome_explicit", "Agent task outcome", "Agent Arena · explicit task outcome"),
    ("agent_tool_efficiency", "Agent efficiency", "Agent Arena · tool efficiency"),
    ("agent_tool_hallucination", "Agent tool accuracy", "Agent Arena · tool hallucination"),
    ("agent_steerability", "Agent steerability", "Agent Arena · steerability"),
    ("agent_praise_complaint", "Agent user feedback", "Agent Arena · praise / complaint"),
]


def get_json(url: str) -> dict:
    request = urllib.request.Request(url, headers={"User-Agent": "llm-pca-data-sync/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def fetch_benchmark(config: str) -> list[dict]:
    # Resolve the current parquet shard via the HF API rather than assuming a
    # filename; shard names can change as the dataset grows.
    encoded = urllib.parse.quote(config, safe="")
    tree_url = f"https://huggingface.co/api/datasets/{DATASET}/tree/main/{encoded}"
    files = get_json(tree_url)
    candidates = [item for item in files if item.get("path", "").split("/")[-1].startswith("latest-") and item.get("path", "").endswith(".parquet")]
    if not candidates:
        raise RuntimeError(f"No latest parquet file found for {config}")
    records = []
    for item in candidates:
        path = item["path"]
        url = f"https://huggingface.co/datasets/{DATASET}/resolve/main/{urllib.parse.quote(path, safe='/')}?download=true"
        request = urllib.request.Request(url, headers={"User-Agent": "llm-pca-data-sync/1.0"})
        with urllib.request.urlopen(request, timeout=120) as response:
            table = pq.read_table(io.BytesIO(response.read()))
        records.extend(table.to_pylist())
    return records


def score_from(record: dict):
    for key in ("rating", "score", "index_score"):
        value = record.get(key)
        if isinstance(value, (int, float)):
            return float(value)
    return None


def clean_name(value: str) -> str:
    value = value.lower()
    value = re.sub(r"\([^)]*\)|\[[^]]*\]", " ", value)
    value = re.sub(r"\b\d{4}-\d{2}-\d{2}\b", " ", value)
    value = re.sub(r"[^a-z0-9]+", "", value)
    return value


def openrouter_catalog() -> list[dict]:
    return get_json("https://openrouter.ai/api/v1/models").get("data", [])


def match_price(model_name: str, provider: str, catalog: list[dict]):
    query = clean_name(model_name)
    provider_key = clean_name(provider)
    best = None
    for item in catalog:
        label = clean_name(item.get("name", ""))
        route = clean_name(item.get("id", "").split("/", 1)[-1])
        exact = query in (label, route)
        ratio = max(SequenceMatcher(None, query, label).ratio(), SequenceMatcher(None, query, route).ratio())
        # A conservative name match avoids attaching a sibling model's price.
        if not exact and ratio < 0.91:
            continue
        price = item.get("pricing") or {}
        prompt = to_number(price.get("prompt"))
        completion = to_number(price.get("completion"))
        if prompt is None and completion is None:
            continue
        route_provider = clean_name(item.get("id", "").split("/", 1)[0])
        provider_bonus = 0.04 if provider_key and (provider_key in route_provider or route_provider in provider_key) else 0
        rank = (1 if exact else 0, ratio + provider_bonus)
        if best is None or rank > best[0]:
            best = (rank, item, prompt, completion)
    if best is None:
        return None
    _, item, prompt, completion = best
    return {
        "prompt": prompt * 1_000_000 if prompt is not None else None,
        "completion": completion * 1_000_000 if completion is not None else None,
        "source": "OpenRouter",
        "modelId": item.get("id"),
        "created": item.get("created"),
    }


def to_number(value):
    try:
        number = float(value)
        return number if number >= 0 else None
    except (TypeError, ValueError):
        return None


def main():
    rows: dict[str, dict] = {}
    used_benchmarks = []
    for config, key, label in BENCHMARKS:
        try:
            records = fetch_benchmark(config)
        except Exception as error:  # Keep a usable snapshot if an optional board is unavailable.
            print(f"Warning: skipping {config}: {error}", file=sys.stderr)
            continue
        count = 0
        for record in records:
            if record.get("category") not in (None, "overall"):
                continue
            name = record.get("model_name")
            score = score_from(record)
            if not name or score is None:
                continue
            entry = rows.setdefault(name, {
                "id": clean_name(name), "name": name,
                "provider": record.get("organization") or "Unknown",
                "license": record.get("license"), "created": None, "scores": {},
            })
            entry["scores"][key] = score
            count += 1
        if count:
            used_benchmarks.append({"key": key, "label": label, "source": f"{DATASET} · {config}", "direction": "higher"})
            print(f"{config}: {count} models")

    if not rows:
        raise RuntimeError("No benchmark data was retrieved; refusing to overwrite the previous snapshot.")

    try:
        catalog = openrouter_catalog()
        for model in rows.values():
            model["price"] = match_price(model["name"], model["provider"], catalog)
            # Catalogue creation dates describe provider listings, not model launch dates.
            model["created"] = model["price"].get("created") if model["price"] else None
        print(f"OpenRouter catalogue: {len(catalog)} models")
    except Exception as error:
        print(f"Warning: pricing unavailable: {error}", file=sys.stderr)
        for model in rows.values():
            model["price"] = None

    # De-duplicate normalized IDs without losing models with punctuation-only differences.
    seen = set()
    output = []
    for model in sorted(rows.values(), key=lambda row: row["name"].casefold()):
        base = model["id"] or "model"
        model_id, suffix = base, 2
        while model_id in seen:
            model_id = f"{base}-{suffix}"
            suffix += 1
        model["id"] = model_id
        seen.add(model_id)
        output.append(model)

    snapshot = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "sources": [
            {"name": "Arena leaderboard dataset", "url": "https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset", "license": "CC BY 4.0"},
            {"name": "OpenRouter model catalogue", "url": "https://openrouter.ai/models", "license": "Provider catalogue; see terms"},
        ],
        "benchmarks": used_benchmarks,
        "models": output,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Wrote {len(output)} models / {len(used_benchmarks)} benchmarks to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
