"""Fill deferred memory from recorded facts without consuming the model prompt."""

from __future__ import annotations

import datetime as dt
from collections import Counter, defaultdict
from typing import Any

from .cloudclient import CloudClient
from .constants import PACIFIC
from .errors import ConfigError, StalePublishError, TransientError
from .memory import derive_memory_candidate_plan
from .models import SnapshotFacts
from .primitives import finite_number
from .validation import validate_memory_item, validate_snapshot


def build_catchup(facts: SnapshotFacts, memory: dict, now: dt.datetime) -> dict:
    """Stage bounded rounds locally. No partial periods or revised existing items."""
    sessions = {row["id"]: row for row in facts.completed_workouts}
    sets = defaultdict(list)
    for row in facts.logged_sets:
        if row.get("setKind") != "warmup":
            sets[row.get("workoutSessionId")].append(row)
    names = {row["id"]: row.get("name") for row in facts.data["exercises"]}
    generated = int(now.timestamp() * 1000)
    staged: list[dict[str, Any]] = []
    source = memory

    def describe(rows: list[dict]) -> str:
        logged = [s for row in rows for s in sets[row["id"]]]
        if not rows:
            return "No completed workouts were logged in this period."
        counts = Counter(s["exerciseId"] for s in logged)
        labels = [
            " ".join(str(names[k]).split())[:38]
            for k, _ in counts.most_common(3) if names.get(k)
        ]
        text = (
            f"{len(rows)} completed workout{'s' if len(rows) != 1 else ''}, "
            f"{len(logged)} logged sets across {len(counts)} exercises."
        )
        if labels:
            text += " Most logged: " + ", ".join(labels) + "."
        if any(not s.get("setKind") for s in logged):
            text += " Includes unclassified sets."
        for field, key, label in (
            ("preWorkoutCheckIn", "perceivedRecovery", "pre-workout recovery"),
            ("postWorkoutFeedback", "sessionRpe", "session RPE"),
        ):
            values = [(row.get(field) or {}).get(key) for row in rows]
            ratings = [v for v in values if finite_number(v) and 0 <= v <= 10]
            if ratings:
                text += f" Mean {label} {sum(ratings)/len(ratings):.1f}/10 ({len(ratings)} rated)."
        return text

    # Each round uses the same period boundaries, provenance and pause rules
    # as the supervisor. Subsequent passes can finish exceptionally long gaps.
    for _ in range(12):
        plan = derive_memory_candidate_plan(facts, source, today=now.date().isoformat())
        state = dict(plan.trusted_state)
        if not plan.candidates:
            break
        for candidate in plan.candidates:
            expected = candidate["expected"]
            if expected["id"] in plan.existing_ids:
                raise ConfigError("An existing memory conflicts with the missing period")
            if expected["memoryType"] == "four_month":
                # Summarize the two halves of the same eight verified windows.
                children = {row["id"]: row for row in [
                    *facts.ai_memory_summaries, *memory["items"], *staged
                ]}
                ids = expected["sourceSummaryIds"]
                bullets = []
                for label, group in (("First half", ids[:4]), ("Second half", ids[4:])):
                    start = children[group[0]]["periodStartAt"]
                    end = children[group[-1]]["periodEndAt"]
                    rows = [row for row in sessions.values() if start <= row["completedAt"] < end]
                    bullets.append(f"{label} — {describe(rows)}")
            else:
                bullets = [describe([sessions[k] for k in expected["sourceSessionIds"]])]
            item = validate_memory_item(
                {**expected, "bullets": bullets}, expected=expected,
                snapshot_updated_at=facts.updated_at, generated_at=generated,
                model="training-log-summary-v1",
            )
            staged.append(item)
            if candidate["cursorField"]:
                state[candidate["cursorField"]] = candidate["cursorValue"]
        source = {**memory, "items": [*memory["items"], *staged], "state": state}
    return {
        "expectedSnapshotUpdatedAt": facts.updated_at,
        "expectedMemoryRevision": memory["revision"],
        "state": state,
        "items": staged,
    }


def catch_up_memory(cloud: CloudClient, *, dry_run: bool = False) -> dict:
    now = dt.datetime.now(PACIFIC)
    _, snapshot = cloud.request("GET", "/api/cloud/snapshot", expected={200})
    facts = validate_snapshot(snapshot, now.date())
    _, memory = cloud.request("GET", "/api/cloud/memory", expected={200})
    batch = build_catchup(facts, memory, now)
    items = batch["items"]
    if items and not dry_run:
        status, _ = cloud.request("PUT", "/api/cloud/memory/catch-up",
                                  body=batch, expected={200, 409})
        if status == 409:
            raise StalePublishError("Memory or workout snapshot changed during catch-up")
        _, saved = cloud.request("GET", "/api/cloud/memory", expected={200})
        by_id = {row["id"]: row for row in saved["items"]}
        if (saved["revision"] != memory["revision"] + 1
                or any(saved["state"].get(k) != v for k, v in batch["state"].items())
                or any(by_id.get(item["id"]) != item for item in items)):
            raise TransientError("Memory catch-up could not be verified")
    return {"dryRun": dry_run, "paused": batch["state"]["paused"],
            "items": dict(Counter(item["memoryType"] for item in items))}
