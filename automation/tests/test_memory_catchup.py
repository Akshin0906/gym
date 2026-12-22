import datetime as dt
import unittest
from unittest.mock import Mock

from test_daily_briefing_runner import PACIFIC, pacific_ms, snapshot_body
from briefing.catchup import build_catchup, catch_up_memory
from briefing.validation import validate_snapshot
from briefing.errors import StalePublishError


class MemoryCatchupTests(unittest.TestCase):
    def setUp(self):
        self.now = dt.datetime.now(PACIFIC)
        self.stamp = int(self.now.timestamp() * 1000)
        self.snapshot = snapshot_body(self.stamp)
        self.data = self.snapshot["snapshot"]["payload"]["data"]
        start = self.now.date() - dt.timedelta(days=115)
        self.start = pacific_ms(start.year, start.month, start.day)
        self.data["aiMemorySettings"] = [{
            "id": "default", "paused": False, "currentContext": "Keep this",
            "windowStartedAt": self.start, "fourMonthStartedAt": self.start,
        }]
        self.data["workoutSessions"] = [
            {"id": str(i), "startedAt": self.start + i, "completedAt": self.start + i + 100,
             "preWorkoutCheckIn": {"perceivedRecovery": 0}} for i in range(32)
        ]
        self.data["loggedSets"] = [
            {"exerciseId": "e", "workoutSessionId": "0", "setKind": kind}
            for kind in ["warmup", "working"]
        ]
        self.memory = {"revision": 1, "state": None, "items": []}

    def build(self):
        return build_catchup(validate_snapshot(self.snapshot, self.now.date()), self.memory, self.now)

    def test_fills_gaps_and_provenance_across_multiple_windows_once(self):
        result = self.build()
        self.assertEqual(result["expectedSnapshotUpdatedAt"], self.stamp)
        self.assertEqual(result["expectedMemoryRevision"], 1)
        self.assertEqual(result["state"]["currentContext"], "Keep this")
        items = result["items"]
        workouts = [i for i in items if i["memoryType"] == "workout"]
        windows = [i for i in items if i["memoryType"] == "two_week"]
        periods = [i for i in items if i["memoryType"] == "four_month"]
        self.assertEqual(len(workouts), 32)
        self.assertIn("1 logged set", workouts[0]["bullets"][0])
        self.assertIn("recovery 0.0", workouts[0]["bullets"][0])
        self.assertEqual(len(windows), 8)
        self.assertEqual(len(periods), 1)
        self.assertEqual(periods[0]["sourceSummaryIds"], [w["id"] for w in windows])
        self.memory.update(items=items, state=result["state"])
        self.assertEqual(self.build()["items"], [])

    def test_paused_memory_and_dry_runs_never_publish(self):
        self.data["aiMemorySettings"][0]["paused"] = True
        self.assertEqual(self.build()["items"], [])
        self.data["aiMemorySettings"][0]["paused"] = False
        cloud = Mock()
        cloud.request.side_effect = [(200, self.snapshot), (200, self.memory)]
        self.assertEqual(catch_up_memory(cloud, dry_run=True)["items"]["workout"], 32)
        self.assertTrue(all(c.args[0] == "GET" for c in cloud.request.call_args_list))

    def test_stale_publish_stops_without_falling_back_to_an_unguarded_write(self):
        cloud = Mock()
        cloud.request.side_effect = [(200, self.snapshot), (200, self.memory), (409, {})]
        with self.assertRaises(StalePublishError):
            catch_up_memory(cloud)
        self.assertEqual(cloud.request.call_args.args, ("PUT", "/api/cloud/memory/catch-up"))
