"""Correctness/performance benchmark for the recommender: python bench.py"""
import random
import statistics
import time
from datetime import datetime, timedelta, timezone

from app import recommender

random.seed(7)
now = datetime(2030, 1, 1, tzinfo=timezone.utc)
cats = ["drama", "documentary", "sci-fi", "comedy", "animation", "thriller", "romance", "history"]
for n_cand, n_hist in [(500, 50), (5000, 200), (20000, 1000)]:
    cands = [{"contentId": f"c{i}", "categories": random.sample(cats, random.randint(1, 3)), "plays7d": random.randint(0, 500),
              "publishedAt": (now - timedelta(days=random.randint(1, 900))).isoformat()} for i in range(n_cand)]
    hist = [{"contentId": f"c{random.randrange(n_cand)}", "positionSeconds": random.randint(0, 3000), "durationSeconds": 3000,
             "completed": random.random() < 0.3, "watchedAt": (now - timedelta(days=random.randint(0, 120))).isoformat()} for _ in range(n_hist)]
    runs = []
    for _ in range(5):
        t = time.perf_counter(); out = recommender.rank(hist, cands, now=now); runs.append((time.perf_counter() - t) * 1000)
    assert out["strategy"] == "personalized" and len(out["items"]) == 10
    assert out == recommender.rank(hist, cands, now=now), "ranking must be deterministic"
    print(f"{n_cand:>6} candidates / {n_hist:>4} history: median {statistics.median(runs):7.1f} ms  (max {max(runs):.1f} ms)")
