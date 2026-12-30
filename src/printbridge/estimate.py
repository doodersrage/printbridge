"""Correct the slicer's time estimates with how long this printer's prints really took."""

from __future__ import annotations

import time
from statistics import median

from pydantic import BaseModel

from . import history
from .jobs import Job, JobStore
from .printers import PrinterStatus

MIN_SAMPLES = 3
RECENT = 20
MIN_SECONDS = 600  # heating dominates shorter prints
RANGE = (0.5, 2.0)  # outside this something else happened, such as a long manual pause


class TimeFactor(BaseModel):
    factor: float = 1.0
    samples: int = 0


def _estimated(rec: history.PrintRecord, jobs: JobStore) -> float | None:
    if rec.estimated:
        return rec.estimated
    # Records from before estimates were stored: use the job, unless it was re-sliced since.
    job = jobs.get(rec.job_id) if rec.job_id else None
    if job and job.stats and job.finished_at and abs(job.finished_at - rec.ended_at) < 10:
        return job.stats.print_seconds
    return None


_cache: tuple[tuple, TimeFactor] | None = None


def time_factor(jobs: JobStore) -> TimeFactor:
    """The correction learned so far; only recalculated when the history file changes."""
    global _cache
    path = history._path()
    try:
        st = path.stat()
    except OSError:
        return TimeFactor()
    key = (str(path), st.st_mtime_ns, st.st_size)
    if _cache is None or _cache[0] != key:
        _cache = (key, _calculate(jobs))
    return _cache[1]


def _calculate(jobs: JobStore) -> TimeFactor:
    ratios = []
    for rec in reversed(history.load()):
        if rec.result != "printed" or not rec.duration or rec.paused:
            continue
        est = _estimated(rec, jobs)
        if est and est >= MIN_SECONDS and RANGE[0] <= rec.duration / est <= RANGE[1]:
            ratios.append(rec.duration / est)
        if len(ratios) == RECENT:
            break
    if len(ratios) < MIN_SAMPLES:
        return TimeFactor(samples=len(ratios))
    return TimeFactor(factor=round(median(ratios), 3), samples=len(ratios))


def time_left(st: PrinterStatus, job: Job | None, factor: TimeFactor) -> float | None:
    """Seconds left: from the corrected estimate once there is enough history, otherwise the host's own figure."""
    if (factor.samples >= MIN_SAMPLES and job and job.stats and job.stats.print_seconds and st.progress is not None):
        return max(0.0, job.stats.print_seconds * factor.factor * (1 - st.progress / 100))
    return st.remaining


def finish_at(st: PrinterStatus, left: float | None) -> float | None:
    return time.time() + left if left and st.state == "Printing" else None
