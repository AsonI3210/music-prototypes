# vendor/: local copies of every external dependency

The pages load these local files first, so the site works without any third-party CDN. If a local file is missing,
the page falls back to the original CDN URL (see `shared/vendor.js`).
`python3 vendor/fetch_vendor.py` re-downloads everything; `manifest.json` lists every file with its exact source URL and size.

| Folder | What | Source | Licence | Size |
|---|---|---|---|---|
| `tone/Tone.js` | Tone.js 14.7.58 | https://unpkg.com/tone@14.7.58/build/Tone.js | MIT | 0.35 MB |
| `magenta/magentamusic.js` | @magenta/music 1.23.1 (bundles tfjs 2.7.0) | https://cdn.jsdelivr.net/npm/@magenta/music@1.23.1/dist/magentamusic.js | Apache-2.0 | 2.5 MB |
| `spice/` | SPICE pitch model v2 | https://tfhub.dev/google/tfjs-model/spice/2/default/1 | Apache-2.0 | 8.8 MB |
| `ddsp/<violin, flute, trumpet, tenor_saxophone>/` | DDSP checkpoints | https://storage.googleapis.com/magentadata/js/checkpoints/ddsp/ | Apache-2.0 | 17.1 MB |
| `mediapipe/vision_bundle.mjs`, `mediapipe/wasm/*` | MediaPipe tasks-vision 0.10.14 | https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/ | Apache-2.0 | 19.3 MB |
| `mediapipe/efficientdet_lite0.tflite` | EfficientDet-Lite0 object detector | https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite | Apache-2.0 | 4.6 MB |
| `mediapipe/hand_landmarker.task` | MediaPipe Hand Landmarker | https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task | Apache-2.0 | 7.8 MB |
| `samples/<instrument>/<note>.mp3` | tonejs-instruments samples (only the notes used) | https://nbrosowsky.github.io/tonejs-instruments/samples/ | CC-BY 3.0, Nicholaus Brosowsky (credited on the Music blocks page) | 14.2 MB |
| `drums/<acoustic-kit, Kit8>/<kick, snare, hihat>.mp3` | Tone.js drum samples | https://tonejs.github.io/audio/drum-samples/ | From the Tonejs/audio repository, credited on the Music blocks page. No separate licence file was found for these samples | 0.03 MB |
