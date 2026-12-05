"""Personalised ranking from watch history, with a safe cold-start fallback. Pure functions, no I/O."""
from __future__ import annotations

from datetime import datetime, timezone

HALF_LIFE_DAYS = 30.0


def _parse(ts, default: datetime) -> datetime:
    if isinstance(ts, datetime):
        return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    if isinstance(ts, str):
        try:
            return datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except ValueError:
            pass
    return default


def _norm(values: dict[str, float]) -> dict[str, float]:
    top = max(values.values(), default=0.0)
    return {k: (v / top if top > 0 else 0.0) for k, v in values.items()}


def rank(history: list[dict], candidates: list[dict], limit: int = 10, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    by_id = {c["contentId"]: c for c in candidates}
    seen_done = {h["contentId"] for h in history if h.get("completed")}

    pop = _norm({c["contentId"]: float(c.get("plays7d", 0)) for c in candidates})
    age_days = {c["contentId"]: max(0.0, (now - _parse(c.get("publishedAt"), now)).total_seconds() / 86400) for c in candidates}
    fresh = {cid: 0.5 ** (d / 90.0) for cid, d in age_days.items()}

    # Category affinity: how much, and how recently, the user actually watched each category.
    affinity: dict[str, float] = {}
    for h in history:
        c = by_id.get(h["contentId"])
        dur = h.get("durationSeconds") or 0
        if not c or dur <= 0:
            continue
        ratio = 1.0 if h.get("completed") else min(1.0, max(0.0, h.get("positionSeconds", 0) / dur))
        decay = 0.5 ** (max(0.0, (now - _parse(h.get("watchedAt"), now)).total_seconds() / 86400) / HALF_LIFE_DAYS)
        for cat in c.get("categories", []):
            affinity[cat] = affinity.get(cat, 0.0) + ratio * decay
    aff = _norm(affinity)

    personalised = bool(aff)
    items = []
    for c in candidates:
        cid = c["contentId"]
        if cid in seen_done:
            continue  # already finished it
        cats = c.get("categories", [])
        a = sum(aff.get(x, 0.0) for x in cats) / len(cats) if cats else 0.0
        if personalised:
            score, reason = 0.7 * a + 0.2 * pop[cid] + 0.1 * fresh[cid], ("because you watch " + max(cats, key=lambda x: aff.get(x, 0.0))) if a > 0 else "popular"
        else:
            score, reason = 0.7 * pop[cid] + 0.3 * fresh[cid], "popular"
        items.append({"contentId": cid, "score": round(score, 4), "reason": reason})
    items.sort(key=lambda i: (-i["score"], i["contentId"]))  # stable, deterministic tie-break
    return {"strategy": "personalized" if personalised else "cold-start-popularity", "items": items[:limit]}
