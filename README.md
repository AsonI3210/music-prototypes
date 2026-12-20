# Music prototypes

Three small, playful music-making interfaces that run entirely in the browser.

| Prototype | What you do |
|---|---|
| 🧱 **Music blocks** | Drag 12 ready-made one-bar loops (beats, bass, chords, tunes) into a 4-row song. Everything fits together. Pause/Resume, and an editor for volume, octave, ½×/1×/2× speed and backwards; your versions are saved under "⭐ My mixes". |
| 🎤 **Voice music** | Record your voice or any sound; it lands in the song automatically. Edit → Preview → Save: pitch, trim, backwards, change it into an instrument (violin, flute, trumpet, sax; an optional AI version on capable machines), or turn claps into drums. |
| 📄 **Music on paper** | A webcam watches brightly coloured objects on a sheet of white paper. Each object you switch ON plays a note: left/right sets the pitch, top/bottom the volume. Save a sound as a repeating track. |
| 🩺 **Diagnostics** | Optional one-click check of microphone, speakers, latency, camera and AI speed. |

## How to use
- Open the site in **Chrome on a laptop or desktop**.
- **Allow the microphone and camera** when the browser asks.
- **Headphones** are recommended, so the microphone doesn't pick up the music.
- For Music on paper: a **white sheet of paper**, **brightly coloured objects** and decent light. Mark the paper's corners once, then press Lock.
- Shift+R shows extra controls (tuning, export, session log).

## Browser requirements
- A recent Chrome or Edge on a laptop or desktop. Other browsers and phones are untested.
- HTTPS (or localhost), so the browser allows the microphone and camera.
- The AI instrument version needs WebGL and a reasonably fast GPU. On the first visit, Voice music measures this silently in the background and shows the "✨ AI version" button only if it is fast enough.
- The first visit downloads the sounds and models: about 7 MB for Music blocks, about 20 MB for Music on paper, and up to about 35 MB for Voice music with the AI. The browser caches them afterwards.

## Privacy
Nothing is uploaded. The site is static files only: no server code, no accounts, no analytics, no cookies.
Microphone audio, camera video, recordings, songs and logs are processed and kept only in your browser.
Some settings (calibration, colours, latency, AI speed) are stored in your browser's local storage.
Files leave your computer only if you click a Download button, which saves them to your own computer.
All libraries, models and samples are served from this site (`vendor/`), not from third-party CDNs.

## Run locally
```bash
python3 -m http.server 8000
# then open http://localhost:8000/
```
No build step and no dependencies to install: plain HTML, CSS and JavaScript modules.

## Licences and attribution
Third-party components keep their own licences:

| Component | Licence |
|---|---|
| Tone.js 14.7.58 | MIT |
| @magenta/music 1.23.1 (incl. TensorFlow.js 2.7.0) | Apache-2.0 |
| SPICE pitch model, DDSP checkpoints (violin, flute, trumpet, tenor saxophone) | Apache-2.0 |
| MediaPipe tasks-vision 0.10.14, EfficientDet-Lite0, Hand Landmarker | Apache-2.0 |
| tonejs-instruments samples by Nicholaus Brosowsky | CC-BY 3.0 |
| Tone.js drum samples (Tonejs/audio repository) | No separate licence file found; credited on the Music blocks page |

Sources, versions and sizes: [`vendor/README.md`](vendor/README.md).
