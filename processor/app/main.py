"""StreamSphere processing + recommendations service (FastAPI). Stateless: Postgres (via the Express API) owns all business data."""
from __future__ import annotations

import json
import logging
import os
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

from . import media, recommender
from .jobs import IdempotentRunner
from .validation import ValidationError, validate_upload

STORAGE_DIR = Path(os.environ.get("STORAGE_DIR", "/data/media")).resolve()
log = logging.getLogger("processor")
logging.basicConfig(level=logging.INFO, format="%(message)s")
runner = IdempotentRunner()
app = FastAPI(title="StreamSphere processor", version="0.1.0")


@app.middleware("http")
async def request_context(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    t0 = time.perf_counter()
    response = await call_next(request)
    response.headers["x-request-id"] = rid
    log.info(json.dumps({"level": "info", "msg": "request", "requestId": rid, "path": request.url.path, "status": response.status_code,
                         "ms": round((time.perf_counter() - t0) * 1000)}))
    return response


class ProcessJob(BaseModel):
    jobId: str = Field(min_length=8, max_length=64)
    kind: str = Field(pattern="^(probe|thumbnail)$")
    storageKey: str = Field(min_length=1, max_length=300)
    mimeType: str
    sizeBytes: int = Field(gt=0)


class HistoryItem(BaseModel):
    contentId: str
    positionSeconds: int = Field(ge=0, default=0)
    durationSeconds: int = Field(ge=0, default=0)
    completed: bool = False
    watchedAt: str | None = None


class Candidate(BaseModel):
    contentId: str
    categories: list[str] = []
    plays7d: int = Field(ge=0, default=0)
    publishedAt: str | None = None


class RecommendRequest(BaseModel):
    history: list[HistoryItem] = Field(default_factory=list, max_length=5000)
    candidates: list[Candidate] = Field(max_length=20000)
    limit: int = Field(default=10, ge=1, le=50)


def _safe_path(storage_key: str) -> Path:
    p = (STORAGE_DIR / storage_key).resolve()
    if STORAGE_DIR not in p.parents:  # blocks ../ traversal and absolute keys
        raise HTTPException(422, "invalid storage key")
    return p


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.get("/readyz")
def readyz():
    if not STORAGE_DIR.exists():
        raise HTTPException(503, "storage not mounted")
    return {"status": "ready"}


@app.post("/v1/jobs/process")
def process(job: ProcessJob, idempotency_key: str = Header(min_length=8, max_length=64)):
    """422 = permanent rejection (do not retry). 503 = transient (worker retries with backoff)."""
    def work() -> dict:
        path = _safe_path(job.storageKey)
        if not path.is_file():
            raise HTTPException(503, "source file not available (storage may be unreachable)")
        try:
            with path.open("rb") as f:
                head = f.read(64)
            validate_upload(path.name, job.mimeType, job.sizeBytes, head)
            meta = media.probe_file(path)
            if job.kind == "probe":
                return meta
            prefix = job.storageKey.rsplit("/", 1)[0].replace("uploads/", "thumbnails/", 1)
            return {"thumbnails": media.make_thumbnails(path, STORAGE_DIR / prefix, prefix, meta["durationSeconds"])}
        except ValidationError as e:
            raise HTTPException(422, str(e)) from e
        except OSError as e:
            raise HTTPException(503, "storage error") from e

    result, replayed = runner.run(idempotency_key, work)
    return {**result, "replayed": replayed}


@app.post("/v1/recommendations")
def recommendations(req: RecommendRequest):
    return recommender.rank([h.model_dump() for h in req.history], [c.model_dump() for c in req.candidates], req.limit)
