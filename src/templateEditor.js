/** @file Template editor: place a picture directly on the map before it becomes a template.
 * Works like wplace's own overlay tool: drag the picture, resize it at its corners, and the pixels are
 * converted live to the wplace palette (palette, color matching and dithering can be chosen).
 *
 * NOTE: maplibre and dataset names MUST be quoted (the build mangles unquoted property names).
 * The "steve-te-" prefix is on purpose not "bm-", so the CSS mangler leaves it alone.
 * @since 1.4.0 (Steve Marble)
 */

import { convertToPalette, createMatcher, getPaletteIndexes, inspectPixels } from './colorConverter.js';
import { reloadMapTiles } from './steveTools.js';

const WORLD = 2048000; // pixels of the whole canvas per side (2048 tiles with 1000 pixels)
const MAX_SIDE = 5000;
const MAX_AREA = 16e6;
const SETTINGS_KEY = 'steveTemplateEditor';
const DEFAULTS = { 'palette': 'all', 'metric': 'lab', 'dithering': false, 'opacity': 85 };
const PICK_HINT = 'Klick zuerst auf einen Pixel auf der Karte.';

let current = null; // the open editor

const getMap = () => (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window)['bmmap'];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** Canvas pixel -> map coordinates */
function pixelToLngLat(x, y) {
  return [x / WORLD * 360 - 180, (Math.atan(Math.exp(Math.PI - 2 * Math.PI * y / WORLD)) - Math.PI / 4) * 360 / Math.PI];
}

/** Map coordinates -> canvas pixel (with fraction) */
export function lngLatToPixel(lng, lat) {
  const sin = Math.sin(lat * Math.PI / 180);
  return [(lng + 180) / 360 * WORLD, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD];
}

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }; } catch (_) { return { ...DEFAULTS }; }
}

/** Looks for the map (up to 2 seconds). Without it pictures can only be placed by coordinates.
 * @returns {Promise<boolean>}
 */
export async function findMap() {
  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  for (let i = 0; i < 20; i++) {
    try { if (page['__steveFindMap']()) return true; } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

/** Opens the editor for a picture.
 * @param {Object} options
 * @param {File} options.file
 * @param {number[]|null} options.coords - [tile x, tile y, pixel x, pixel y] of the top left corner, null = middle of the screen
 * @param {number|null} options.extraColorsBitmap - unlocked colors, null = unknown (not logged in)
 * @param {() => number[]} options.getSelectedPixel - pixel the user clicked last
 * @param {(blob: Blob, name: string, coords: number[]) => Promise<void>} options.onCreate
 */
export async function openTemplateEditor({ file, coords, extraColorsBitmap, getSelectedPixel, onCreate }) {
  current?.close();
  const source = await readPicture(file);
  current?.close(); // another picture was opened in the meantime

  const map = getMap();
  const settings = loadSettings();
  if (settings['palette'] === 'unlocked' && extraColorsBitmap == null) settings['palette'] = 'all';
  const ratio = source.width / source.height;
  const box = { x: 0, y: 0, w: source.width, h: source.height }; // in canvas pixels
  let smooth = !source.pixelArt;
  let asIs = source.finished; // finished picture: taken over 1:1, no scaling and no color change
  let locked = true; // keep the aspect ratio
  let fixed = false; // drag the map instead of the picture
  let closed = false;
  let run = 0; // number of the latest conversion
  let pending = null; // the running conversion
  let result = null; // stats of the picture that is shown, null while it is outdated
  let timer = null;
  let matcher = null, matcherKey = '';

  // ---- elements ----
  injectStyles();
  const container = map['getContainer']();
  const layer = document.createElement('div');
  layer.className = 'steve-te-layer';
  layer.innerHTML = `<canvas class="steve-te-picture"></canvas>${['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map(h => `<div class="steve-te-handle" data-handle="${h}"></div>`).join('')}`;
  container.appendChild(layer);
  const canvas = layer.querySelector('canvas');
  const handles = [...layer.querySelectorAll('[data-handle]')];

  const panel = document.createElement('div');
  panel.id = 'steve-te-panel';
  panel.innerHTML = `
    <div class="steve-te-head"><b>🖼️ Template platzieren</b><button data-close title="Schließen (Esc)">✕</button></div>
    <div class="steve-te-body">
      <input type="text" data-name title="Name des Templates" maxlength="120">
      <div class="steve-te-row">
        <button data-fix></button>
        <button data-center title="Bild in die Mitte des Bildschirms holen">🎯 Herholen</button>
      </div>
      <div class="steve-te-note"><span data-note></span><button data-mode></button></div>
      <label class="steve-te-title steve-te-adjust">Größe</label>
      <div class="steve-te-row steve-te-adjust">
        <input type="number" data-w min="1" step="1" title="Breite in Pixeln"> ×
        <input type="number" data-h min="1" step="1" title="Höhe in Pixeln">
        <button data-lock></button>
      </div>
      <div class="steve-te-row steve-te-adjust">
        <button data-size="original" title="${source.width} × ${source.height}">Original</button>
        <button data-size="half">½</button>
        <button data-size="double">×2</button>
        <button data-size="fit" title="An den Bildschirm anpassen">Einpassen</button>
      </div>
      <label class="steve-te-title">Position oben links (Tile X, Y · Pixel X, Y)</label>
      <div class="steve-te-row steve-te-pos">
        <input type="number" data-pos="0" min="0" max="2047"><input type="number" data-pos="1" min="0" max="2047">
        <input type="number" data-pos="2" min="0" max="999"><input type="number" data-pos="3" min="0" max="999">
        <button data-pick title="Auf den zuletzt angeklickten Pixel setzen">📍</button>
      </div>
      <label class="steve-te-title steve-te-adjust">Farben</label>
      <div class="steve-te-grid steve-te-adjust">
        <span>Palette</span>
        <select data-set="palette">
          <option value="all">Alle Farben</option>
          <option value="unlocked"${extraColorsBitmap == null ? ' disabled' : ''}>Nur freigeschaltete${extraColorsBitmap == null ? ' (nicht eingeloggt)' : ''}</option>
          <option value="free">Nur kostenlose</option>
        </select>
        <span>Farbanpassung</span>
        <select data-set="metric">
          <option value="lab">Perzeptuell</option>
          <option value="ciede2000">CIEDE2000</option>
          <option value="compuphase">Gewichtetes RGB</option>
        </select>
        <span>Skalierung</span>
        <select data-smooth>
          <option value="1">Weich (Fotos)</option>
          <option value="0">Scharf (Pixel-Art)</option>
        </select>
      </div>
      <label class="steve-te-check steve-te-adjust" title="Mischt benachbarte Pixel für weichere Farbübergänge"><input type="checkbox" data-dither> Dithering</label>
      <div class="steve-te-grid">
        <span>Deckkraft</span>
        <input type="range" data-opacity min="10" max="100" step="5">
      </div>
      <div class="steve-te-stats" data-stats></div>
      <div class="steve-te-row">
        <button data-close>Abbrechen</button>
        <button class="steve-te-primary" data-create>Template erstellen</button>
      </div>
    </div>`;
  document.body.appendChild(panel);
  const mainPanel = document.getElementById('bm-overlay'); // out of the way while placing, it would cover the picture
  const mainPanelDisplay = mainPanel?.style.display;
  if (mainPanel) mainPanel.style.display = 'none';
  const $ = (selector) => panel.querySelector(selector);
  const message = (text) => { $('[data-stats]').textContent = text; };

  // ---- picture on the map ----
  let drawn = '';
  function place() {
    if (closed) return;
    const corner = (x, y) => { const p = map['project'](pixelToLngLat(x, y)); return [p['x'], p['y']]; };
    const a = corner(box.x, box.y), b = corner(box.x + box.w, box.y), c = corner(box.x, box.y + box.h);
    const key = [...a, ...b, ...c, box.w, box.h].join();
    if (key === drawn) return;
    drawn = key;
    canvas.style.width = `${box.w}px`;
    canvas.style.height = `${box.h}px`;
    // Maps the picture onto its three projected corners, so it also follows a rotated map
    canvas.style.transform = `matrix(${(b[0] - a[0]) / box.w},${(b[1] - a[1]) / box.w},${(c[0] - a[0]) / box.h},${(c[1] - a[1]) / box.h},${a[0]},${a[1]})`;
    for (const el of handles) {
      const h = el.dataset['handle'];
      const u = h.includes('w') ? 0 : h.includes('e') ? 1 : 0.5, v = h.includes('n') ? 0 : h.includes('s') ? 1 : 0.5;
      el.style.transform = `translate(${a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * v}px,${a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * v}px)`;
    }
  }
  const loop = () => { if (!closed) { place(); requestAnimationFrame(loop); } };
  try { map['on']('move', place); } catch (_) {} // no lag behind the map while it moves

  /** Canvas pixel (with fraction) under the mouse */
  function pixelAt(clientX, clientY) {
    const rect = container.getBoundingClientRect();
    const p = map['unproject']([clientX - rect.left, clientY - rect.top]);
    return lngLatToPixel(p['lng'], p['lat']);
  }
  const screenScale = () => 512 * 2 ** map['getZoom']() / WORLD; // screen pixels per canvas pixel
  const viewCenter = () => { const c = map['getCenter'](); return lngLatToPixel(c['lng'], c['lat']); };
  const viewSize = () => [container.clientWidth / screenScale(), container.clientHeight / screenScale()];

  // ---- size and position ----
  /** Biggest allowed size with the given proportions */
  function limit(w, h) {
    const s = Math.min(1, MAX_SIDE / w, MAX_SIDE / h, Math.sqrt(MAX_AREA / (w * h)));
    return [Math.max(1, Math.floor(w * s + 1e-6)), Math.max(1, Math.floor(h * s + 1e-6))];
  }
  function setBox(next) {
    const [w, h] = asIs ? [source.width, source.height]
      : limit(Math.max(1, Math.round(next.w ?? box.w)), Math.max(1, Math.round(next.h ?? box.h)));
    const resized = w !== box.w || h !== box.h;
    box.w = w; box.h = h;
    box.x = clamp(Math.round(next.x ?? box.x), 0, WORLD - w);
    box.y = clamp(Math.round(next.y ?? box.y), 0, WORLD - h);
    syncInputs();
    place();
    if (resized) scheduleConversion();
  }
  const resizeAroundCenter = (w, h) => setBox({ w, h, x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2 });
  const fitInto = (w, h) => { const s = Math.min(w / source.width, h / source.height); return [source.width * s, source.height * s]; };
  const getCoords = () => [Math.floor(box.x / 1000), Math.floor(box.y / 1000), box.x % 1000, box.y % 1000];
  const moveToCenter = () => { const [x, y] = viewCenter(); setBox({ x: x - box.w / 2, y: y - box.h / 2 }); };

  function syncInputs() {
    const set = (el, value) => { if (el !== document.activeElement) el.value = value; };
    set($('[data-w]'), box.w);
    set($('[data-h]'), box.h);
    getCoords().forEach((v, i) => set($(`[data-pos="${i}"]`), v));
  }
  function syncButtons() {
    $('[data-fix]').textContent = fixed ? '🔒 Bild fixiert' : '✋ Bild beweglich';
    $('[data-fix]').title = fixed ? 'Ziehen bewegt die Karte. Klicken, um das Bild zu bewegen.' : 'Ziehen bewegt das Bild. Klicken, um es zu fixieren und die Karte zu bewegen.';
    $('[data-lock]').textContent = locked ? '🔗' : '⛓️‍💥';
    $('[data-lock]').title = locked ? 'Seitenverhältnis gesperrt' : 'Seitenverhältnis frei';
    layer.classList.toggle('steve-te-fixed', fixed);
    layer.classList.toggle('steve-te-locked', locked);
    layer.classList.toggle('steve-te-as-is', asIs);
    panel.classList.toggle('steve-te-as-is', asIs);
    $('[data-note]').textContent = asIs ? `✅ Fertiges Bild erkannt: ${source.width} × ${source.height}, wird 1:1 übernommen. Größe und Farben bleiben genau so.`
      : source.finished ? 'Das fertige Bild wird jetzt nach deinen Einstellungen angepasst.'
      : source.exact ? `Das Bild ist zu groß für eine 1:1-Übernahme (höchstens ${MAX_SIDE} Pixel pro Seite und ${MAX_AREA / 1e6} Mio. insgesamt).`
      : 'Das Bild enthält Farben, die es in wplace nicht gibt, und wird deshalb umgerechnet.';
    $('[data-mode]').textContent = asIs ? 'Trotzdem anpassen' : 'Zurück zu 1:1';
    $('[data-mode]').style.display = source.finished ? '' : 'none';
  }

  // ---- conversion ----
  function scheduleConversion() {
    run++; // stops a running conversion
    result = null;
    message('Farben werden angepasst …');
    clearTimeout(timer);
    timer = setTimeout(convert, 80);
  }
  function convert() {
    clearTimeout(timer);
    const id = ++run;
    pending = (async () => {
      // Finished pictures always use all colors, so every color finds itself and nothing changes
      const palette = asIs ? 'all' : settings['palette'], metric = asIs ? 'lab' : settings['metric'];
      const key = `${palette},${metric}`;
      if (key !== matcherKey) {
        matcher = createMatcher(getPaletteIndexes(palette, extraColorsBitmap), metric);
        matcherKey = key;
      }
      const { w, h } = box;
      const picture = asIs ? source.canvas : resample(source.canvas, w, h, smooth);
      const context = picture.getContext('2d', { willReadFrequently: true });
      const image = context.getImageData(0, 0, w, h);
      const cancelled = () => closed || id !== run;
      const stats = await convertToPalette(image.data, w, h, matcher, !asIs && settings['dithering'], cancelled);
      if (!stats || closed || id !== run) return;
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').putImageData(image, 0, 0);
      result = stats;
      message(`${stats.pixels.toLocaleString('de-DE')} Pixel · ${stats.colors.size} ${stats.colors.size === 1 ? 'Farbe' : 'Farben'}`);
    })().catch((error) => {
      console.error('[Steve Marble] conversion failed', error);
      if (id === run) message(`Umwandeln fehlgeschlagen: ${error.message}`);
    });
    return pending;
  }

  // ---- mouse / touch ----
  let drag = null;
  function startDrag(e) {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    document.activeElement?.blur?.();
    drag = { id: e.pointerId, handle: e.target.dataset['handle'] || null, from: pixelAt(e.clientX, e.clientY), box: { ...box } };
    e.target.setPointerCapture(e.pointerId);
  }
  function moveDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const [px, py] = pixelAt(e.clientX, e.clientY);
    const start = drag.box, h = drag.handle;
    const dx = px - drag.from[0], dy = py - drag.from[1];
    if (!h) { setBox({ x: start.x + dx, y: start.y + dy }); return; }
    let w = start.w + (h.includes('e') ? dx : h.includes('w') ? -dx : 0);
    let height = start.h + (h.includes('s') ? dy : h.includes('n') ? -dy : 0);
    w = Math.max(1, Math.round(w)); height = Math.max(1, Math.round(height));
    if (locked) {
      if (w / start.w > height / start.h) height = w / ratio; else w = height * ratio;
    }
    [w, height] = limit(Math.max(1, Math.round(w)), Math.max(1, Math.round(height)));
    // The opposite side stays where it is
    setBox({ w, h: height, x: h.includes('w') ? start.x + start.w - w : start.x, y: h.includes('n') ? start.y + start.h - height : start.y });
  }
  const endDrag = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  layer.addEventListener('pointerdown', startDrag);
  layer.addEventListener('pointermove', moveDrag);
  layer.addEventListener('pointerup', endDrag);
  layer.addEventListener('pointercancel', endDrag);
  // Zooming with the mouse over the picture zooms the map
  layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    map['getCanvasContainer']().dispatchEvent(new WheelEvent('wheel', {
      deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, bubbles: true, cancelable: true
    }));
  }, { passive: false });

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName || '') || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { 'ArrowLeft': [-1, 0], 'ArrowRight': [1, 0], 'ArrowUp': [0, -1], 'ArrowDown': [0, 1] }[e.key];
    if (!step || fixed) return;
    e.preventDefault();
    e.stopPropagation();
    const n = e.shiftKey ? 10 : 1;
    setBox({ x: box.x + step[0] * n, y: box.y + step[1] * n });
  }
  window.addEventListener('keydown', onKey, true);

  panel.addEventListener('keydown', (e) => e.stopPropagation()); // no wplace shortcuts while typing

  // ---- panel ----
  const save = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (_) {} };
  $('[data-name]').value = file.name.replace(/\.[^/.]+$/, '');
  panel.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => close(); });
  $('[data-fix]').onclick = () => { fixed = !fixed; syncButtons(); };
  $('[data-center]').onclick = moveToCenter;
  $('[data-lock]').onclick = () => { locked = !locked; syncButtons(); if (locked) setBox({ w: box.w, h: box.w / ratio }); };
  $('[data-w]').onchange = (e) => { const w = Number(e.target.value); e.target.blur(); if (w >= 1) setBox({ w, h: locked ? w / ratio : box.h }); else syncInputs(); };
  $('[data-h]').onchange = (e) => { const h = Number(e.target.value); e.target.blur(); if (h >= 1) setBox({ h, w: locked ? h * ratio : box.w }); else syncInputs(); };
  panel.querySelectorAll('[data-size]').forEach(b => {
    b.onclick = () => {
      const size = {
        'original': () => [source.width, source.height],
        'half': () => [box.w / 2, box.h / 2],
        'double': () => [box.w * 2, box.h * 2],
        'fit': () => fitInto(...viewSize().map(v => v * 0.6))
      }[b.dataset['size']]();
      resizeAroundCenter(...limit(Math.max(1, Math.round(size[0])), Math.max(1, Math.round(size[1]))));
      if (b.dataset['size'] === 'fit') moveToCenter();
    };
  });
  panel.querySelectorAll('[data-pos]').forEach(input => {
    input.onchange = () => {
      const c = getCoords();
      const i = Number(input.dataset['pos']);
      if (input.value !== '') c[i] = clamp(Math.round(Number(input.value)), 0, i < 2 ? 2047 : 999);
      input.blur();
      setBox({ x: c[0] * 1000 + c[2], y: c[1] * 1000 + c[3] });
    };
  });
  $('[data-pick]').onclick = () => {
    const c = getSelectedPixel()?.map(Number);
    if (c?.length !== 4 || !c.every(Number.isFinite)) { message(PICK_HINT); return; }
    setBox({ x: c[0] * 1000 + c[2], y: c[1] * 1000 + c[3] });
  };
  panel.querySelectorAll('[data-set]').forEach(select => {
    select.value = settings[select.dataset['set']];
    select.onchange = () => { settings[select.dataset['set']] = select.value; save(); scheduleConversion(); };
  });
  $('[data-smooth]').value = smooth ? '1' : '0';
  $('[data-smooth]').onchange = (e) => { smooth = e.target.value === '1'; scheduleConversion(); };
  $('[data-mode]').onclick = () => {
    asIs = !asIs;
    syncButtons();
    resizeAroundCenter(source.width, source.height);
    scheduleConversion();
  };
  $('[data-dither]').checked = settings['dithering'];
  $('[data-dither]').onchange = (e) => { settings['dithering'] = e.target.checked; save(); scheduleConversion(); };
  const applyOpacity = () => { canvas.style.opacity = settings['opacity'] / 100; };
  $('[data-opacity]').value = settings['opacity'];
  $('[data-opacity]').oninput = (e) => { settings['opacity'] = Number(e.target.value); applyOpacity(); };
  $('[data-opacity]').onchange = save;
  makeMovable(panel, panel.querySelector('.steve-te-head'));

  $('[data-create]').onclick = async () => {
    const button = $('[data-create]');
    if (button.disabled) return;
    button.disabled = true;
    panel['inert'] = true; // nothing may change while the template is being created
    layer.classList.add('steve-te-busy');
    try {
      if (!result) await convert();
      if (closed || !result) return;
      if (!result.pixels) { message('Das Bild ist komplett durchsichtig.'); return; }
      message('Template wird erstellt …');
      const blob = await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG konnte nicht erzeugt werden')), 'image/png'));
      await onCreate(blob, $('[data-name]').value.trim() || 'Template', getCoords());
      close();
      reloadMapTiles();
    } catch (error) {
      console.error('[Steve Marble] could not create the template', error);
      message(`Template konnte nicht erstellt werden: ${error.message}`);
    } finally {
      button.disabled = false;
      panel['inert'] = false;
      layer.classList.remove('steve-te-busy');
    }
  };

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    window.removeEventListener('keydown', onKey, true);
    try { map['off']('move', place); } catch (_) {}
    layer.remove();
    panel.remove();
    if (mainPanel) mainPanel.style.display = mainPanelDisplay;
    if (current === editor) current = null;
  }
  const editor = { close };
  current = editor;

  // ---- start: a useful size in a place where it can be seen ----
  applyOpacity();
  syncButtons();
  let size = [source.width, source.height];
  if (!source.exact) { // finished templates keep their size, other pictures are made to fit the screen
    const [vw, vh] = map['getZoom']() < 11 ? [500, 500] : viewSize().map(v => v * 0.6);
    if (size[0] > vw || size[1] > vh) size = fitInto(vw, vh);
  }
  const [w, h] = limit(Math.max(1, Math.round(size[0])), Math.max(1, Math.round(size[1])));
  if (coords) setBox({ w, h, x: coords[0] * 1000 + coords[2], y: coords[1] * 1000 + coords[3] });
  else { const [x, y] = viewCenter(); setBox({ w, h, x: x - w / 2, y: y - h / 2 }); }
  const onScreen = Math.max(box.w / viewSize()[0], box.h / viewSize()[1]);
  if (coords || onScreen > 1 || onScreen < 0.1) {
    const scale = Math.min(container.clientWidth * 0.6 / box.w, container.clientHeight * 0.6 / box.h);
    map['flyTo']({ 'center': pixelToLngLat(box.x + box.w / 2, box.y + box.h / 2), 'zoom': clamp(Math.log2(scale * WORLD / 512), 2, 18), 'duration': 800 });
  }
  convert();
  loop();
}

/** Loads the picture and finds out what kind it is */
async function readPicture(file) {
  // First with the raw numbers of the file: an embedded color profile must not shift the colors of a finished picture
  let picture = null;
  try { picture = await decodePicture(file, { 'colorSpaceConversion': 'none' }); } catch (_) {}
  if (!picture?.exact) picture = await decodePicture(file);
  const { width, height } = picture;
  picture.finished = picture.exact && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_AREA;
  return picture;
}

async function decodePicture(file, options) {
  const bitmap = await createImageBitmap(file, options);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const state = { exact: true, seen: new Set() };
  for (let y = 0; y < canvas.height && (state.exact || state.seen.size <= 128); y += 256) {
    inspectPixels(context.getImageData(0, y, canvas.width, Math.min(256, canvas.height - y)).data, state);
  }
  return { canvas, width: canvas.width, height: canvas.height, exact: state.exact, pixelArt: state.exact || state.seen.size <= 128 };
}

/** Scales the picture. Smooth shrinking goes in halves, otherwise browsers skip source pixels. */
function resample(source, width, height, smooth) {
  let from = source, w = source.width, h = source.height;
  for (;;) {
    const nextW = smooth ? Math.max(width, Math.ceil(w / 2)) : width;
    const nextH = smooth ? Math.max(height, Math.ceil(h / 2)) : height;
    const to = document.createElement('canvas');
    to.width = nextW;
    to.height = nextH;
    const context = to.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = smooth;
    context.imageSmoothingQuality = 'high';
    context.drawImage(from, 0, 0, w, h, 0, 0, nextW, nextH);
    if (nextW === width && nextH === height) return to;
    from = to; w = nextW; h = nextH;
  }
}

function makeMovable(el, handle) {
  let start = null;
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = el.getBoundingClientRect();
    start = [e.clientX - r.left, e.clientY - r.top];
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!start) return;
    el.style.left = `${clamp(e.clientX - start[0], 0, innerWidth - 60)}px`;
    el.style.top = `${clamp(e.clientY - start[1], 0, innerHeight - 40)}px`;
    el.style.bottom = 'auto';
  });
  handle.addEventListener('pointerup', () => { start = null; });
  handle.addEventListener('pointercancel', () => { start = null; });
}

function injectStyles() {
  if (document.getElementById('steve-te-styles')) return;
  const style = document.createElement('style');
  style.id = 'steve-te-styles';
  style.textContent = `
    .steve-te-layer { position:absolute; inset:0; overflow:hidden; pointer-events:none; z-index:5; }
    .steve-te-picture { position:absolute; left:0; top:0; max-width:none; transform-origin:0 0; image-rendering:pixelated; pointer-events:auto; cursor:move; touch-action:none; }
    .steve-te-handle { position:absolute; left:-8px; top:-8px; width:16px; height:16px; box-sizing:border-box; background:#fff; border:3px solid #2563eb; border-radius:4px; pointer-events:auto; touch-action:none; }
    .steve-te-handle[data-handle="nw"], .steve-te-handle[data-handle="se"] { cursor:nwse-resize; }
    .steve-te-handle[data-handle="ne"], .steve-te-handle[data-handle="sw"] { cursor:nesw-resize; }
    .steve-te-handle[data-handle="n"], .steve-te-handle[data-handle="s"] { cursor:ns-resize; }
    .steve-te-handle[data-handle="e"], .steve-te-handle[data-handle="w"] { cursor:ew-resize; }
    .steve-te-locked .steve-te-handle:is([data-handle="n"],[data-handle="e"],[data-handle="s"],[data-handle="w"]), .steve-te-fixed .steve-te-handle, .steve-te-as-is .steve-te-handle { display:none; }
    .steve-te-fixed .steve-te-picture, .steve-te-busy .steve-te-picture, .steve-te-busy .steve-te-handle { pointer-events:none; }
    #steve-te-panel { position:fixed; left:60px; top:70px; width:290px; max-width:calc(100vw - 16px); max-height:calc(100vh - 90px); z-index:10002; display:flex; flex-direction:column;
      background:#1e293b; color:#f1f5f9; border:1px solid #334155; border-radius:14px; box-shadow:0 20px 40px rgba(0,0,0,.55);
      font:13px 'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
    #steve-te-panel .steve-te-head { display:flex; justify-content:space-between; align-items:center; padding:10px 12px; border-bottom:1px solid #334155; cursor:move; user-select:none; touch-action:none; }
    #steve-te-panel .steve-te-head button { flex:none; background:none; border:none; color:#94a3b8; font-size:16px; padding:0 4px; }
    #steve-te-panel .steve-te-body { overflow-y:auto; padding:10px 12px; display:flex; flex-direction:column; gap:8px; }
    #steve-te-panel .steve-te-row { display:flex; align-items:center; gap:6px; }
    #steve-te-panel .steve-te-grid { display:grid; grid-template-columns:auto 1fr; align-items:center; gap:6px 8px; }
    #steve-te-panel .steve-te-title { color:#94a3b8; font-size:11px; margin-bottom:-4px; }
    #steve-te-panel .steve-te-check { display:flex; align-items:center; gap:6px; cursor:pointer; }
    #steve-te-panel.steve-te-as-is .steve-te-adjust { display:none; }
    #steve-te-panel .steve-te-note { display:flex; flex-direction:column; gap:6px; background:#0f172a; border:1px solid #334155; border-radius:8px; padding:8px; color:#cbd5e1; font-size:12px; line-height:1.4; }
    #steve-te-panel.steve-te-as-is .steve-te-note { border-color:#16a34a; }
    #steve-te-panel .steve-te-stats { color:#cbd5e1; font-size:12px; min-height:16px; }
    #steve-te-panel input:not([type=range]):not([type=checkbox]), #steve-te-panel select { background:#0f172a; color:#f1f5f9; border:1px solid #475569; border-radius:6px; padding:4px 6px; min-width:0; width:100%; box-sizing:border-box; font-size:12px; }
    #steve-te-panel input[type=range] { width:100%; }
    #steve-te-panel .steve-te-pos input { padding:4px 2px; text-align:center; appearance:textfield; -moz-appearance:textfield; }
    #steve-te-panel .steve-te-pos input::-webkit-inner-spin-button { display:none; }
    #steve-te-panel button { flex:1 1 auto; background:#334155; color:#f1f5f9; border:1px solid #475569; border-radius:6px; padding:5px 8px; cursor:pointer; font-size:12px; white-space:nowrap; }
    #steve-te-panel button:hover { filter:brightness(1.15); }
    #steve-te-panel button:disabled { opacity:.6; cursor:wait; }
    #steve-te-panel button.steve-te-primary { background:linear-gradient(135deg,#3b82f6,#2563eb); border-color:#2563eb; font-weight:600; }
    @media (max-width:640px) { #steve-te-panel { left:8px; top:auto; bottom:8px; max-height:45vh; } }
  `;
  document.head.appendChild(style);
}
