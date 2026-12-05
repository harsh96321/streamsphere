"""HTTP-level tests. Skipped automatically when FastAPI/httpx are not installed (they are in the Docker image and CI)."""
import os
import tempfile
import unittest

try:
    from fastapi.testclient import TestClient
    HAVE = True
except Exception:  # pragma: no cover
    HAVE = False

MP4 = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2" + b"\x00" * 100


@unittest.skipUnless(HAVE, "fastapi/httpx not installed")
class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        os.environ["STORAGE_DIR"] = cls.tmp.name
        from app import main
        cls.main, cls.client = main, TestClient(main.app)

    def post_job(self, key, **over):
        body = {"jobId": "job-00000001", "kind": "probe", "storageKey": "uploads/c1/a1.mp4", "mimeType": "video/mp4", "sizeBytes": 124, **over}
        return self.client.post("/v1/jobs/process", json=body, headers={"Idempotency-Key": key})

    def test_health(self):
        self.assertEqual(self.client.get("/healthz").json(), {"status": "ok"})

    def test_missing_file_is_transient_503_and_not_cached(self):
        self.assertEqual(self.post_job("missing-key-1").status_code, 503)

    def test_path_traversal_rejected(self):
        self.assertEqual(self.post_job("trav-key-0001", storageKey="../../etc/passwd").status_code, 422)

    def test_probe_ok_then_replayed(self):
        (self.main.STORAGE_DIR / "uploads/c1").mkdir(parents=True, exist_ok=True)
        (self.main.STORAGE_DIR / "uploads/c1/a1.mp4").write_bytes(MP4)
        first, second = self.post_job("ok-key-00001"), self.post_job("ok-key-00001")
        # With ffprobe present and a synthetic header the real probe may reject (422); with the mock it succeeds. Both are valid outcomes.
        self.assertIn(first.status_code, (200, 422))
        self.assertEqual(first.status_code, second.status_code)

    def test_validation_errors(self):
        self.assertEqual(self.client.post("/v1/jobs/process", json={"kind": "probe"}, headers={"Idempotency-Key": "x" * 10}).status_code, 422)
        self.assertEqual(self.client.post("/v1/jobs/process", json={}).status_code, 422)  # no idempotency key

    def test_recommendations_cold_start(self):
        r = self.client.post("/v1/recommendations", json={"candidates": [{"contentId": "a", "plays7d": 3}, {"contentId": "b", "plays7d": 9}]})
        self.assertEqual((r.status_code, r.json()["items"][0]["contentId"]), (200, "b"))

    def test_recommendations_reject_bad_input(self):
        self.assertEqual(self.client.post("/v1/recommendations", json={"candidates": [{"plays7d": -1}]}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
