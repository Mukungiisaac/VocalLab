from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import librosa
import numpy as np
import scipy.signal
import os
import traceback

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

@app.get("/ping")
async def ping():
    return {"status": "ok"}

# Serve index.html and JS/CSS with no-cache so browser always gets fresh files
@app.get("/")
async def serve_index():
    return FileResponse(
        os.path.join(FRONTEND_DIR, "index.html"),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"}
    )

@app.get("/app.js")
async def serve_js():
    return FileResponse(
        os.path.join(FRONTEND_DIR, "app.js"),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        media_type="application/javascript"
    )

@app.get("/style.css")
async def serve_css():
    return FileResponse(
        os.path.join(FRONTEND_DIR, "style.css"),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        media_type="text/css"
    )


@app.get("/style.css")
async def serve_css():
    return FileResponse(
        os.path.join(FRONTEND_DIR, "style.css"),
        headers={"Cache-Control": "no-store"},
        media_type="text/css",
    )


@app.post("/analyze")
async def analyze_vocal(file: UploadFile = File(...)):
    temp_raw = f"temp_raw_{file.filename}"
    temp_wav = "temp_converted.wav"

    content = await file.read()
    if not content:
        return {"feedback": "Empty audio", "tip": "Try again."}

    with open(temp_raw, "wb") as handle:
        handle.write(content)

    print(f"Received file: {file.filename}, size: {len(content)} bytes")

    try:
        y, sr = librosa.load(temp_raw, sr=22050, mono=True)
        print(f"Loaded audio: {len(y)} samples at {sr}Hz ({len(y) / sr:.2f}s)")

        if len(y) < sr * 0.5:
            return {"feedback": "Too short", "tip": "Sing for at least 1 second."}

        if np.max(np.abs(y)) > 0:
            y = y / np.max(np.abs(y))

        fmin = 150.0
        fmax = 1100.0

        print("Running pYIN...")
        f0, voiced_flag, voiced_probs = librosa.pyin(y, fmin=fmin, fmax=fmax, sr=sr)

        voiced_count = int(np.sum(voiced_flag))
        nan_count = int(np.sum(np.isnan(f0)))
        print(f"pYIN result: {len(f0)} frames, {voiced_count} voiced, {nan_count} NaN")

        if voiced_count < 5 or np.all(np.isnan(f0)):
            print("pYIN found too little, falling back to YIN")
            f0_yin = librosa.yin(y, fmin=fmin, fmax=fmax, sr=sr)
            f0_yin = np.where((f0_yin > fmin) & (f0_yin < fmax), f0_yin, np.nan)
            f0 = f0_yin
            voiced_flag = ~np.isnan(f0)

        times = librosa.times_like(f0, sr=sr)

        target_notes = ["C4", "D4", "E4", "F4", "G4"]
        target_pitches = [librosa.note_to_hz(note) for note in target_notes]

        raw_pitches = [
            float(pitch)
            for i, pitch in enumerate(f0)
            if voiced_flag[i] and not np.isnan(pitch)
        ]

        if not raw_pitches:
            return {"feedback": "No voice detected", "tip": "Try singing louder or check your mic."}

        avg_raw = float(np.mean(raw_pitches))
        target_mean = float(np.mean(target_pitches))
        shift_ratio = avg_raw / target_mean
        shifted_target_pitches = [pitch * shift_ratio for pitch in target_pitches]
        print(
            f"User avg pitch: {avg_raw:.1f}Hz, target mean: {target_mean:.1f}Hz, shift ratio: {shift_ratio:.3f}"
        )

        user_pitch_series = []
        target_pitch_series = []
        accuracy_series = []
        voiced_times = []

        # A forgiving match window makes scoring feel more human.
        tolerance_cents = 80

        for i, pitch in enumerate(f0):
            if not voiced_flag[i] or np.isnan(pitch):
                continue

            progress = i / len(f0)
            target_idx = min(
                int(progress * len(shifted_target_pitches)),
                len(shifted_target_pitches) - 1,
            )
            target_hz = shifted_target_pitches[target_idx]

            diff_cents = 1200 * np.log2(pitch / target_hz)

            status = "on"
            if diff_cents < -tolerance_cents:
                status = "flat"
            elif diff_cents > tolerance_cents:
                status = "sharp"

            user_pitch_series.append(float(pitch))
            target_pitch_series.append(float(target_hz))
            accuracy_series.append(status)
            voiced_times.append(float(times[i]))

        print(f"Voiced frames collected: {len(user_pitch_series)}")

        if len(user_pitch_series) >= 5:
            kernel = min(
                5,
                len(user_pitch_series)
                if len(user_pitch_series) % 2 != 0
                else len(user_pitch_series) - 1,
            )
            if kernel >= 3:
                user_pitch_series = list(
                    scipy.signal.medfilt(user_pitch_series, kernel_size=kernel)
                )

        if not user_pitch_series:
            return {"feedback": "No voice detected", "tip": "Try singing louder or check your mic."}

        avg_pitch = float(np.mean(user_pitch_series))

        window_size = 5
        detected_notes = []
        for i in range(0, len(user_pitch_series), window_size):
            segment = user_pitch_series[i:i + window_size]
            if not segment:
                continue

            seg_avg = float(np.mean(segment))
            try:
                note = librosa.midi_to_note(librosa.hz_to_midi(seg_avg))
                if not detected_notes or detected_notes[-1] != note:
                    detected_notes.append(note)
            except Exception:
                pass

        print(f"Stable notes: {detected_notes}")

        def smart_slice(values):
            return values if len(values) < 50 else values[::5]

        flats = accuracy_series.count("flat")
        sharps = accuracy_series.count("sharp")
        on_count = accuracy_series.count("on")
        total = len(accuracy_series)

        score = 0.0
        for status in accuracy_series:
            if status == "on":
                score += 1.0
            elif status in ("flat", "sharp"):
                score += 0.4

        accuracy_score = (score / total) * 100
        points = max(5, round(accuracy_score))

        difficulty_tip = None
        if avg_pitch < 120:
            difficulty_tip = "You're singing very low. Try a more comfortable range."
        elif avg_pitch > 900:
            difficulty_tip = "You're singing very high. Try relaxing into a lower register."

        if flats / total > 0.6:
            feedback = "Singing Below Target"
            tip = difficulty_tip or (
                "You're consistently under the notes. Try aiming slightly higher and support with breath."
            )
        elif sharps / total > 0.6:
            feedback = "Overshooting the Notes"
            tip = difficulty_tip or "You're pushing past the target. Relax and control your pitch."
        elif (flats + sharps) / total < 0.15:
            feedback = "Excellent Pitch Control"
            tip = difficulty_tip or "Great job! Your pitch is locked in and very stable."
        else:
            feedback = "Good Pitch Control"
            tip = difficulty_tip or "Solid effort. Focus on smoother transitions between notes."

        result = {
            "average_pitch": round(avg_pitch, 2),
            "accuracy_score": round(accuracy_score, 2),
            "points": points,
            "notes": detected_notes[:8],
            "pitch_over_time": smart_slice(user_pitch_series),
            "target_pitch": smart_slice(target_pitch_series),
            "time_stamps": [round(time_value, 2) for time_value in smart_slice(voiced_times)],
            "accuracy": smart_slice(accuracy_series),
            "feedback": feedback,
            "tip": tip,
            "stats": {
                "on_count": on_count,
                "flat_count": flats,
                "sharp_count": sharps,
                "total_frames": total,
            },
        }

        print(
            f"Returning {len(result['pitch_over_time'])} pitch points, score: {points}, feedback: {feedback}"
        )
        return result

    except Exception as exc:
        print(f"Error during analysis: {str(exc)}")
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))
    finally:
        for temp_file in [temp_raw, temp_wav]:
            if os.path.exists(temp_file):
                os.remove(temp_file)


if __name__ == "__main__":
    import socket
    import uvicorn

    def find_free_port(start=8000, end=8020):
        for port in range(start, end):
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
                try:
                    sock.bind(("0.0.0.0", port))
                    return port
                except OSError:
                    continue
        raise RuntimeError("No free port found in range 8000-8020")

    port = find_free_port()
    print(f"Starting VocalLab backend on port {port}")
    uvicorn.run(app, host="0.0.0.0", port=port)
