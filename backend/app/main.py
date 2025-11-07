from __future__ import annotations

import functools
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

BASE_DIR = Path(__file__).resolve().parents[2]
VIDEO_PATH = BASE_DIR / "frontend" / "accident_sample2.mp4"

app = FastAPI(title="Traffic Crash Detector", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@dataclass
class DetectionResult:
    video_name: str
    duration: float
    fps: float
    events: List[Dict[str, float]]
    generated_at: float


_CACHE: DetectionResult | None = None
_CACHE_MTIME: float | None = None


def _compute_threshold(history: List[float]) -> float:
    if len(history) < 5:
        return 25.0
    recent = np.array(history[-120:])
    median = float(np.median(recent))
    mad = float(np.median(np.abs(recent - median))) * 1.4826  # approx std dev
    jitter = max(5.0, mad * 5.0)
    return median + jitter


def analyse_video() -> DetectionResult:
    if not VIDEO_PATH.exists():
        raise HTTPException(status_code=404, detail="Accident sample video not found.")

    capture = cv2.VideoCapture(str(VIDEO_PATH))
    if not capture.isOpened():
        raise HTTPException(status_code=500, detail="Unable to open accident sample video.")

    fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
    total_frames = capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0
    duration = total_frames / fps if fps else 0.0

    previous_gray: np.ndarray | None = None
    difference_history: List[float] = []
    events: List[Dict[str, float]] = []
    top_candidates: List[tuple[float, float]] = []

    frame_index = 0
    last_event_time = -10.0

    try:
        while True:
            ok, frame = capture.read()
            if not ok:
                break

            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            gray = cv2.GaussianBlur(gray, (5, 5), 0)

            if previous_gray is None:
                previous_gray = gray
                frame_index += 1
                continue

            diff = cv2.absdiff(gray, previous_gray)
            score = float(np.mean(diff))
            difference_history.append(score)

            threshold = _compute_threshold(difference_history)
            current_time = frame_index / fps if fps else frame_index

            if score > threshold:
                # Only register a new crash if we are at least 2 seconds away from the last one.
                if current_time - last_event_time >= 2.0:
                    events.append(
                        {
                            "timestamp_seconds": round(current_time, 3),
                            "score": round(score, 2),
                            "window_start": round(max(0.0, current_time - 1.0), 3),
                            "window_end": round(current_time + 2.0, 3),
                        }
                    )
                    last_event_time = current_time
            top_candidates.append((score, current_time))
            top_candidates.sort(reverse=True)
            if len(top_candidates) > 10:
                top_candidates = top_candidates[:10]

            previous_gray = gray
            frame_index += 1
    finally:
        capture.release()

    if not events and top_candidates:
        selected: List[Dict[str, float]] = []
        for score, timestamp in top_candidates:
            if all(abs(timestamp - item["timestamp_seconds"]) < 1.5 for item in selected):
                continue
            selected.append(
                {
                    "timestamp_seconds": round(timestamp, 3),
                    "score": round(score, 2),
                    "window_start": round(max(0.0, timestamp - 1.0), 3),
                    "window_end": round(timestamp + 2.0, 3),
                }
            )
            if len(selected) >= 3:
                break
        events.extend(selected)

    events.sort(key=lambda item: item["timestamp_seconds"])

    return DetectionResult(
        video_name=VIDEO_PATH.name,
        duration=round(duration, 2),
        fps=round(fps, 3),
        events=events,
        generated_at=time.time(),
    )


def _load_results(force: bool = False) -> DetectionResult:
    global _CACHE, _CACHE_MTIME

    mtime = VIDEO_PATH.stat().st_mtime if VIDEO_PATH.exists() else None

    if not force and _CACHE is not None and _CACHE_MTIME == mtime:
        return _CACHE

    result = analyse_video()
    _CACHE = result
    _CACHE_MTIME = mtime
    return result


@app.get("/accident/events")
def get_accident_events(refresh: bool = Query(False, description="Re-run analysis ignoring cached results")):
    result = _load_results(force=refresh)
    return {
        "video_name": result.video_name,
        "duration": result.duration,
        "fps": result.fps,
        "generated_at": result.generated_at,
        "events": result.events,
    }


@app.get("/health")
def healthcheck():
    return {"status": "ok", "video_available": VIDEO_PATH.exists()}

