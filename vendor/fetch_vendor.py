"""Download every external dependency into vendor/. Re-runnable; skips files that already exist.
Usage: python3 vendor/fetch_vendor.py      Writes vendor/manifest.json (path, source URL, bytes) and prints failures."""
import json, os, sys, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
UA = {'User-Agent': 'Mozilla/5.0 (vendor script)'}
manifest, failed = [], []

def get(url, rel):
    path = os.path.join(ROOT, rel)
    if not os.path.exists(path):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                data = r.read()
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'wb') as f: f.write(data)
        except Exception as e:
            failed.append((rel, url, str(e))); print('FAIL', rel, url, e); return None
    manifest.append({'path': rel, 'source': url, 'bytes': os.path.getsize(path)})
    return path

def tfjs_model(base, rel_dir, model_url=None):
    """model.json + weight shards listed in its weightsManifest."""
    p = get(model_url or base + 'model.json', f'{rel_dir}/model.json')
    if not p: return
    for group in json.load(open(p)).get('weightsManifest', []):
        for shard in group['paths']:
            get(base + shard, f'{rel_dir}/{shard}')

# Tone.js 14.7.58 (MIT)
get('https://unpkg.com/tone@14.7.58/build/Tone.js', 'tone/Tone.js')
# @magenta/music 1.23.1 (Apache-2.0), bundles its own tfjs 2.7 + Tone
get('https://cdn.jsdelivr.net/npm/@magenta/music@1.23.1/dist/magentamusic.js', 'magenta/magentamusic.js')
# SPICE pitch model (Apache-2.0), TF Hub (loaded with fromTFHub -> model.json?tfjs-format=file)
# (tfhub.dev redirects each file to a signed Kaggle URL, so every file goes through tfhub with ?tfjs-format=file)
SPICE = 'https://tfhub.dev/google/tfjs-model/spice/2/default/1/'
p = get(SPICE + 'model.json?tfjs-format=file', 'spice/model.json')
if p:
    for group in json.load(open(p)).get('weightsManifest', []):
        for shard in group['paths']:
            get(SPICE + shard + '?tfjs-format=file', 'spice/' + shard)
# DDSP checkpoints (Apache-2.0)
for inst in ['violin', 'flute', 'trumpet', 'tenor_saxophone']:
    base = f'https://storage.googleapis.com/magentadata/js/checkpoints/ddsp/{inst}/'
    tfjs_model(base, f'ddsp/{inst}')
    get(base + 'settings.json', f'ddsp/{inst}/settings.json')
# MediaPipe tasks-vision 0.10.14 (Apache-2.0) + EfficientDet-Lite0 int8 (Apache-2.0)
MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/'
get(MP + 'vision_bundle.mjs', 'mediapipe/vision_bundle.mjs')
for f in ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']:
    get(MP + 'wasm/' + f, 'mediapipe/wasm/' + f)
get('https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite', 'mediapipe/efficientdet_lite0.tflite')
get('https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', 'mediapipe/hand_landmarker.task')  # hand mask
# tonejs-instruments samples actually used (CC-BY 3.0): must match SAMPLE_NOTES in shared/instruments.js
sys.path.insert(0, ROOT)
NOTES = {
  'violin': ['G3', 'C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6', 'E6', 'A6'],
  'flute': ['C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6', 'E6', 'A6'],
  'trumpet': ['F3', 'A3', 'C4', 'F4', 'G4', 'D5', 'F5', 'A5', 'C6'],
  'saxophone': ['D3', 'F3', 'B3', 'C4', 'E4', 'G4', 'A4', 'C5', 'E5', 'G5'],
  'piano': ['C2', 'E2', 'A2', 'C3', 'E3', 'A3', 'C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6'],
  'bass-electric': ['E1', 'G1', 'E2', 'G2', 'E3', 'G3'],
  'guitar-acoustic': ['D2', 'G2', 'C3', 'E3', 'A3', 'C4', 'E4', 'A4', 'C5'],
  'xylophone': ['G4', 'C5', 'G5', 'C6', 'G6', 'C7'],
}
for inst, notes in NOTES.items():
    for n in notes:
        get(f'https://nbrosowsky.github.io/tonejs-instruments/samples/{inst}/{n.replace("#", "s")}.mp3', f'samples/{inst}/{n}.mp3')
# Tone.js drum samples (Tonejs/audio repo, MIT)
for kit in ['acoustic-kit', 'Kit8']:
    for part in ['kick', 'snare', 'hihat']:
        get(f'https://tonejs.github.io/audio/drum-samples/{kit}/{part}.mp3', f'drums/{kit}/{part}.mp3')

json.dump(manifest, open(os.path.join(ROOT, 'manifest.json'), 'w'), indent=1)
total = sum(m['bytes'] for m in manifest)
print(f'{len(manifest)} files, {total / 1e6:.1f} MB, {len(failed)} failed')
for f in failed: print('  FAILED', *f)
