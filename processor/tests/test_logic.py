import tempfile
import threading
import shutil
import subprocess
import unittest
from unittest import mock
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app import media, recommender
from app.jobs import IdempotentRunner
from app.validation import ValidationError, validate_upload

MP4_HEAD = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2"
WEBM_HEAD = b"\x1a\x45\xdf\xa3" + b"\x00" * 10 + b"webm" + b"\x00" * 20
NOW = datetime(2030, 1, 1, tzinfo=timezone.utc)


class ValidationTests(unittest.TestCase):
    def test_valid_mp4_and_webm(self):
        self.assertEqual(validate_upload("a.mp4", "video/mp4", 100, MP4_HEAD), "mp4")
        self.assertEqual(validate_upload("a.webm", "video/webm", 100, WEBM_HEAD), "webm")

    def test_rejects_bad_extension_mime_size_and_content(self):
        for args in [("a.exe", "video/mp4", 100, MP4_HEAD), ("a.mp4", "application/zip", 100, MP4_HEAD),
                     ("a.mp4", "video/mp4", 0, MP4_HEAD), ("a.mp4", "video/mp4", 6 * 1024**3, MP4_HEAD),
                     ("a.mp4", "video/mp4", 100, b"MZ" + b"\x00" * 40), ("noextension", "video/mp4", 100, MP4_HEAD)]:
            with self.assertRaises(ValidationError, msg=str(args[:3])):
                validate_upload(*args)

    def test_disguised_file_is_caught(self):  # a webm renamed to .mp4 but declared mp4
        with self.assertRaises(ValidationError):
            validate_upload("a.mp4", "video/mp4", 100, WEBM_HEAD)


class MediaTests(unittest.TestCase):
    GOOD = {"streams": [{"codec_type": "audio"}, {"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080}],
            "format": {"duration": "5400.5", "bit_rate": "4000000"}}

    def test_parse_ffprobe(self):
        m = media.parse_ffprobe(self.GOOD)
        self.assertEqual((m["width"], m["height"], m["codec"], m["bitrateKbps"]), (1920, 1080, "h264", 4000))
        self.assertAlmostEqual(m["durationSeconds"], 5400.5)

    def test_parse_rejects_bad_streams(self):
        for bad in [{"streams": [{"codec_type": "audio"}], "format": {"duration": "10"}},
                    {"streams": [{"codec_type": "video", "width": 640, "height": 360}], "format": {}},
                    {"streams": [{"codec_type": "video", "width": 640, "height": 360}], "format": {"duration": "-5"}},
                    {"streams": [{"codec_type": "video", "width": 640, "height": 360}], "format": {"duration": "999999"}},
                    {"streams": [{"codec_type": "video", "width": 2, "height": 2}], "format": {"duration": "10"}}]:
            with self.assertRaises(ValidationError):
                media.parse_ffprobe(bad)

    def test_thumbnail_plan(self):
        ts = media.plan_thumbnails(100, 5)
        self.assertEqual(ts, [10, 30, 50, 70, 90])
        short = media.plan_thumbnails(2, 5)  # shorter than requested count: never beyond the end, never 0
        self.assertTrue(all(1 <= t <= 2 for t in short))
        with self.assertRaises(ValidationError):
            media.plan_thumbnails(0)

    def test_make_thumbnails_mock_writes_files(self):
        with tempfile.TemporaryDirectory() as d, mock.patch("app.media.shutil.which", return_value=None):
            out = media.make_thumbnails(Path(d) / "x.mp4", Path(d) / "t", "thumbnails/x", 60, 3)
            self.assertEqual(len(out), 3)
            self.assertTrue(all((Path(d) / "t" / Path(o["storageKey"]).name).exists() for o in out))


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "ffmpeg/ffprobe not installed")
class RealMediaTests(unittest.TestCase):
    def test_probe_and_thumbnails_on_a_generated_video(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "sample.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=10",
                            "-pix_fmt", "yuv420p", str(src)], check=True, timeout=60)
            meta = media.probe_file(src)
            self.assertEqual((meta["width"], meta["height"], meta["codec"]), (320, 240, "h264"))
            self.assertAlmostEqual(meta["durationSeconds"], 4.0, delta=0.3)
            self.assertNotIn("mock", meta)
            thumbs = media.make_thumbnails(src, Path(d) / "t", "thumbnails/x", meta["durationSeconds"], 3)
            self.assertEqual(len(thumbs), 3)
            for t in thumbs:
                f = Path(d) / "t" / Path(t["storageKey"]).name
                self.assertTrue(f.exists() and f.stat().st_size > 100 and f.read_bytes()[:2] == b"\xff\xd8")  # real JPEG
                self.assertFalse(t["mock"])

    def test_corrupt_file_is_a_permanent_rejection(self):
        with tempfile.TemporaryDirectory() as d:
            bad = Path(d) / "bad.mp4"
            bad.write_bytes(MP4_HEAD + b"garbage" * 50)
            with self.assertRaises(ValidationError):
                media.probe_file(bad)


class JobTests(unittest.TestCase):
    def test_same_key_runs_once(self):
        calls = []
        r = IdempotentRunner()
        a, replay_a = r.run("job-key-1", lambda: calls.append(1) or {"v": 1})
        b, replay_b = r.run("job-key-1", lambda: calls.append(1) or {"v": 2})
        self.assertEqual((len(calls), a, b, replay_a, replay_b), (1, {"v": 1}, {"v": 1}, False, True))

    def test_failure_is_not_cached_so_retry_really_retries(self):
        r = IdempotentRunner()
        def boom():
            raise RuntimeError("transient")
        with self.assertRaises(RuntimeError):
            r.run("job-key-2", boom)
        self.assertEqual(r.run("job-key-2", lambda: {"ok": True})[0], {"ok": True})

    def test_concurrent_duplicates_execute_once(self):
        r, count, lock = IdempotentRunner(), [0], threading.Lock()
        def slow():
            with lock:
                count[0] += 1
            import time; time.sleep(0.05)
            return {"n": count[0]}
        threads = [threading.Thread(target=lambda: r.run("same-key-1", slow)) for _ in range(8)]
        [t.start() for t in threads]; [t.join() for t in threads]
        self.assertEqual(count[0], 1)


def cand(cid, cats, plays=0, days_old=10):
    return {"contentId": cid, "categories": cats, "plays7d": plays, "publishedAt": (NOW - timedelta(days=days_old)).isoformat()}


class RecommenderTests(unittest.TestCase):
    CANDS = [cand("scifi-a", ["sci-fi"], 5), cand("scifi-b", ["sci-fi"], 1), cand("doc-a", ["documentary"], 50), cand("comedy-a", ["comedy"], 20)]

    def test_cold_start_falls_back_to_popularity(self):
        r = recommender.rank([], self.CANDS, now=NOW)
        self.assertEqual(r["strategy"], "cold-start-popularity")
        self.assertEqual(r["items"][0]["contentId"], "doc-a")

    def test_history_shifts_ranking_toward_watched_category(self):
        hist = [{"contentId": "scifi-a", "positionSeconds": 1000, "durationSeconds": 1000, "completed": True, "watchedAt": NOW.isoformat()}]
        r = recommender.rank(hist, self.CANDS, now=NOW)
        self.assertEqual(r["strategy"], "personalized")
        self.assertEqual(r["items"][0]["contentId"], "scifi-b")  # least popular title overall, but the only unseen sci-fi
        ids = [i["contentId"] for i in r["items"]]
        self.assertLess(ids.index("scifi-b"), ids.index("comedy-a"))

    def test_completed_titles_are_excluded(self):
        hist = [{"contentId": "scifi-a", "positionSeconds": 1000, "durationSeconds": 1000, "completed": True, "watchedAt": NOW.isoformat()}]
        self.assertNotIn("scifi-a", [i["contentId"] for i in recommender.rank(hist, self.CANDS, now=NOW)["items"]])

    def test_recent_watching_outweighs_old(self):
        old = [{"contentId": "doc-a", "positionSeconds": 1000, "durationSeconds": 1000, "completed": True, "watchedAt": (NOW - timedelta(days=400)).isoformat()}]
        new = [{"contentId": "scifi-a", "positionSeconds": 1000, "durationSeconds": 1000, "completed": True, "watchedAt": NOW.isoformat()}]
        cands = self.CANDS + [cand("doc-b", ["documentary"], 5)]
        self.assertEqual(recommender.rank(old + new, cands, now=NOW)["items"][0]["contentId"], "scifi-b")

    def test_garbage_history_is_ignored_safely(self):
        hist = [{"contentId": "ghost", "positionSeconds": 5, "durationSeconds": 0, "watchedAt": "not-a-date"}]
        self.assertEqual(recommender.rank(hist, self.CANDS, now=NOW)["strategy"], "cold-start-popularity")

    def test_limit_and_determinism(self):
        a, b = recommender.rank([], self.CANDS, limit=2, now=NOW), recommender.rank([], list(reversed(self.CANDS)), limit=2, now=NOW)
        self.assertEqual(len(a["items"]), 2)
        self.assertEqual(a, b)


if __name__ == "__main__":
    unittest.main()
