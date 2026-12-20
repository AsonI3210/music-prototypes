// On-page instructions: the home-page intro and each page's "How it works" card.
// EDIT THE TEXT HERE. HTML is allowed (<b>, <i>). Labels in bold should match the real buttons on the page.
// Each card opens by default on the first visit to its page; "Got it" collapses it (remembered per page in
// localStorage mp.help.<page>); the "❓ Help" button in the header reopens it.

export const HELP = {
  home: {
    intro: [
      'Three ways to make music in your browser: with ready-made loops, with your voice, and with objects on paper. Suggested order: <b>🧱 Music blocks → 🎤 Voice music → 📄 Music on paper</b>.',
      '<b>Before you start:</b> use <b>Chrome on a laptop or desktop</b>, allow the <b>microphone and camera</b> when asked, and wear <b>headphones</b> if you can. Each page has a <b>❓ Help</b> button. Everything stays on your computer; nothing is uploaded.',
      'If the mic, camera or AI doesn\'t seem to work, run <b>🩺 Diagnostics</b> (below). <b>Shift+R</b> shows extra controls (export, session log, tuning).',
    ],
  },
  p4: {
    steps: [
      'Click a block in the palette to hear it.',
      'Drag it onto the song grid (or click the block, then click a square).',
      'Press <b>▶ Play</b>. <b>⏸ Pause</b> pauses; <b>■ Stop</b> stops and goes back to the start.',
      'Click a block to change it: volume, high/low, speed, backwards. Press <b>💾 Save your custom tune</b> to keep your version in <b>⭐ My mixes</b>.',
      '<b>✕</b> removes a block from the song. Every block fits with every other one, so try anything!',
    ],
  },
  p1: {
    steps: [
      'Pick a row (<b>Beat</b>, <b>Melody</b>, <b>Bass</b> or <b>Free</b>) and press its <b>🎤 Record</b>.',
      'Listen for the 4 clicks, then make your sound on <b>GO!</b> You have about 2 seconds.',
      'Your sound appears in the song and under <b>My sounds</b>. Press <b>▶ Play</b> to hear it with the rest.',
      'Click a sound to change it: pitch, trim, backwards, turn a hum into an instrument, or turn claps into drums. On fast computers, <b>✨ AI version</b> makes a more realistic instrument (it takes a few seconds).',
      'Press <b>💾 Save your custom tune</b> to keep a changed version.',
    ],
    tips: 'Tip: with <b>🎧 Headphones on</b> switched on, you can record while the song plays.',
  },
  p2: {
    groups: [
      { label: 'Set up once', steps: [
        'Put a white sheet of paper flat where the camera can see all of it, and press <b>📷 Start camera</b>.',
        'Click the 4 paper corners in the camera view, in the order shown, then press <b>🔒 Lock calibration</b>.',
      ] },
      { label: 'Play', steps: [
        'Put a brightly coloured object on the paper. Red, green, blue and yellow are ready; for another colour, click the object in the camera view to teach it. Switch it <b>ON</b> in the Objects list.',
        'Move it: left/right changes the note, top/bottom changes the volume.',
        'Press <b>💾 Save</b> to turn the current sound into a repeating track, then press <b>▶ Play</b>. Click a track (or <b>✏️ Change</b>) to change its note, sound or rhythm.',
      ] },
    ],
    tips: 'Tips: use even light and bright blue, green, red or yellow objects (not skin-coloured, brown, white or shiny), and only one object per colour.',
  },
  diagnostics: {
    text: 'Checks your microphone, speakers, camera and AI speed. Press <b>▶ Run all</b>. Use speakers (not headphones) for the delay test. You only need this if something isn\'t working.',
  },
};

const KEY = page => `mp.help.${page}`;
export function isHelpClosed(page) { try { return localStorage.getItem(KEY(page)) === 'closed'; } catch { return false; } }
function remember(page, closed) { try { localStorage.setItem(KEY(page), closed ? 'closed' : 'open'); } catch { /* ignore */ } }

function cardHtml(h) {
  const ol = (steps, start = 1) => `<ol class="help-steps" start="${start}">${steps.map(s => `<li>${s}</li>`).join('')}</ol>`;
  let body = '';
  if (h.steps) body = ol(h.steps);
  else if (h.groups) { let n = 1; body = h.groups.map(g => { const html = `<div class="help-group">${g.label}</div>${ol(g.steps, n)}`; n += g.steps.length; return html; }).join(''); }
  else if (h.text) body = `<p>${h.text}</p>`;
  if (h.tips) body += `<p class="help-tip">${h.tips}</p>`;
  return `<div class="help-head"><b>How it works</b><button type="button" class="help-close" id="helpGotIt">👍 Got it</button></div>${body}`;
}

/** Called by mountHeader. after: element to insert after. Returns a function that opens the help (for the ❓ button), or null. */
export function mountHelp(page, after) {
  const h = HELP[page];
  if (!h) return null;
  if (h.intro) { // home: always-visible intro, not collapsible
    const div = document.createElement('div');
    div.className = 'help-intro'; div.id = 'helpCard';
    div.innerHTML = h.intro.map(p => `<p>${p}</p>`).join('');
    after.after(div);
    return () => { div.scrollIntoView({ behavior: 'smooth', block: 'center' }); div.classList.remove('flash'); void div.offsetWidth; div.classList.add('flash'); };
  }
  const card = document.createElement('section');
  card.className = 'help-card'; card.id = 'helpCard'; card.setAttribute('aria-label', 'How it works');
  card.innerHTML = cardHtml(h);
  after.after(card);
  const set = open => {
    card.hidden = !open;
    document.body.classList.toggle('help-open', open);
    document.getElementById('helpBtn')?.classList.toggle('on', open);
  };
  set(!isHelpClosed(page));
  card.querySelector('#helpGotIt').onclick = () => { set(false); remember(page, true); };
  return () => { set(true); remember(page, false); card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
}
