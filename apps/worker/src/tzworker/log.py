"""Structured JSON logs, one object per line.

Only the fields passed explicitly are written. Nothing derived from audio or transcripts
may ever be passed here: job ids, sizes, timings and error codes only.
"""

from __future__ import annotations

import json
import sys
import time


def log(event: str, **fields: object) -> None:
    record = {"ts": round(time.time(), 3), "event": event, **fields}
    sys.stdout.write(json.dumps(record, separators=(",", ":")) + "\n")
    sys.stdout.flush()
