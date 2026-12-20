import Tone from './tone.js';
import { offline } from './offline.js';
import { engine, mountTransportBar, BAR_SECONDS } from './engine.js';
import { createClip, clipBlock } from './clips.js';
import { Grid } from './grid.js';

mountTransportBar(document.getElementById('transport'));
document.getElementById('testSynth').onclick = () => engine.testSynth();

// Two 1-bar test clips rendered offline from synths: a 4-on-the-floor kick and a C-E-G-C arpeggio.
async function makeTestClips() {
  const kick = await offline(() => {
    const k = new Tone.MembraneSynth().toDestination();
    for (let i = 0; i < 4; i++) k.triggerAttackRelease('C1', '8n', i * BAR_SECONDS / 4);
  }, BAR_SECONDS);
  const arp = await offline(() => {
    const s = new Tone.Synth({ oscillator: { type: 'triangle' } }).toDestination();
    ['C4', 'E4', 'G4', 'C5'].forEach((n, i) => s.triggerAttackRelease(n, '8n', i * BAR_SECONDS / 4));
  }, BAR_SECONDS);
  return [
    createClip({ name: 'Test kick', buffer: kick, kind: 'percussive' }),
    createClip({ name: 'Test arp', buffer: arp, kind: 'melodic' }),
  ];
}

const grid = new Grid(document.getElementById('grid'), {
  rows: [1, 2, 3, 4].map(i => ({ label: `Row ${i}` })),
  onChange: () => { document.getElementById('status').textContent = JSON.stringify(grid.toJSON()); },
});
const tray = document.getElementById('tray');
const clips = await makeTestClips();
clips.forEach(c => tray.appendChild(clipBlock(c)));
grid.place(0, 0, clips[0].id);
grid.place(1, 1, clips[1].id);
window.__test = { engine, grid, clips, Tone };
document.body.dataset.ready = '1';
