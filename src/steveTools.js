/** @file "Steve Tools" panel - features added by the Steve Marble fork:
 *  - Pixel Finder: colors with only a few pixels left (< N) and jump to every single pixel
 *  - Changes: new wrong pixels (own mistakes + other players) with position, count, painter, time
 *  - Error map: switch and live counter, visible on every tab
 *  - Display: pause the template display, dim/hide wrong placed pixels inside templates, hide finished colors in the color filter
 * @since 1.1.0 (Steve Marble)
 */

import { checkForUpdate, getInstalledVersion, openUpdate } from './updateChecker.js';
import { getPanelScale, setPanelScale, PANEL_SCALE_MIN, PANEL_SCALE_MAX } from './panelLayout.js';
import { colorpalette, canvasPosToLatLng, formatGermanDateTime, escapeHTML } from './utils.js';
import pixelTracker from './pixelTracker.js';
import { getCachedTileCount, isTileRefreshPaused, toggleTileRefreshPause } from './tileManager.js';

let ctx = null; // { templateManager, overlay, flyTo, errorMap }
let panel = null;
let activeTab = 'finder';
let finderCursor = new Map(); // colorKey -> index of the next pixel for "Next"
let changesFilter = 'problems';
let renderTimer = null;
let changesHelpOpen = false;
const openColors = new Set(); // colour keys unfolded in the Pixel Finder

const svg = (path) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const ICON_CLOSE = svg('<path d="M18 6 6 18M6 6l12 12"/>');
const ICON_REFRESH = svg('<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5"/>');
const ICON_PIN = svg('<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>');
const ICON_CHEVRON = svg('<path d="m9 6 6 6-6 6"/>');
const ICON_CHECK = svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>');
const ICON_SEARCH = svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>');
const ICON_IMAGE = svg('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="1.5"/><path d="m21 15-5-5L5 21"/>');
const ICON_ALERT = svg('<path d="M12 7v6M12 17h.01"/><circle cx="12" cy="12" r="9.5"/>');
const ICON_USER = svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>');

/** HTML of an on/off switch. @param {string} attribute - data attribute to find it again */
const switchHTML = (attribute, on, label) => `<button type="button" role="switch" class="bmst-switch" ${attribute} aria-checked="${!!on}" aria-label="${label}"></button>`;

const HIDE_DONE_KEY = 'bmHideDoneColors';
const FINDER_LIMIT_KEY = 'bmFinderLimit';

/** Entry point, called once from main.js */
export function initSteveTools(context) {
  ctx = context;
  injectStyles();
  applyHideDoneColors(getHideDoneColors());
  pixelTracker.onChange(() => scheduleRender());
  updateBadge();
  // Check all template tiles once after page load: finds changes made while the page was closed
  startupScan();

  // Add the launcher button to the map (container is created by main.js)
  const observer = new MutationObserver(() => addLauncher());
  observer.observe(document.body, { childList: true, subtree: true });
  addLauncher();
  setInterval(updateErrorMapBar, 1000); // live counter
}

function addLauncher() {
  const container = document.querySelector('#bm-map-button-container');
  if (!container || container.querySelector('#bm-button-steve-tools')) return;
  const btn = document.createElement('button');
  btn.id = 'bm-button-steve-tools';
  btn.innerHTML = '🧰';
  btn.className = 'btn btn-lg btn-square sm:btn-xl z-30 shadow-md text-base-content/80';
  btn.title = 'Steve Tools (Error Map, Pixel Finder, neue falsche Pixel, Anzeige)';
  btn.onclick = () => toggleSteveTools();
  container.insertBefore(btn, container.firstChild);
  updateBadge();
}

/** Freezes the template display or continues it. The state is saved and survives a reload.
 * @since 1.6.0
 */
export function toggleTemplatePause() {
  const paused = toggleTileRefreshPause(ctx.templateManager);
  if (!paused) reloadMapTiles(); // show the current state right away
  ctx.overlay?.handleDisplayStatus?.(paused
    ? `⏸️ Template-Anzeige pausiert (${getCachedTileCount()} Tiles eingefroren). Fortsetzen: 🧰 → Anzeige`
    : '▶️ Template-Anzeige läuft wieder');
  updateBadge();
  if (activeTab === 'display') render();
}

/** Opens/closes the panel (optionally on a given tab) */
export function toggleSteveTools(tab) {
  if (panel && document.body.contains(panel) && (!tab || tab === activeTab)) {
    panel.remove();
    panel = null;
    return;
  }
  if (tab) activeTab = tab;
  if (!panel || !document.body.contains(panel)) buildPanel();
  render();
}

// ---------------------------------------------------------------- hide finished colors (feature 4)

export function getHideDoneColors() {
  try { return JSON.parse(localStorage.getItem(HIDE_DONE_KEY) ?? 'false'); } catch (_) { return false; }
}

export function setHideDoneColors(enabled) {
  try { localStorage.setItem(HIDE_DONE_KEY, JSON.stringify(!!enabled)); } catch (_) {}
  applyHideDoneColors(!!enabled);
  document.querySelectorAll('.bm-hide-done-toggle').forEach(b => updateHideDoneButton(b));
  panel?.querySelector('[data-hide-done]')?.setAttribute('aria-checked', String(!!enabled));
}

function applyHideDoneColors(enabled) {
  document.documentElement.classList.toggle('bm-hide-done', !!enabled);
}

/** Creates a toggle button for the color filter ("0 Left ausblenden") */
export function createHideDoneButton() {
  const btn = document.createElement('button');
  btn.className = 'bm-hide-done-toggle';
  btn.type = 'button';
  btn.style.cssText = `
    padding: 2px 6px; border-radius: 6px; cursor: pointer; white-space: nowrap;
    border: 1px solid rgba(255,255,255,0.2); color: white; font-size: 0.75em;
  `;
  btn.onclick = (e) => { e.stopPropagation(); setHideDoneColors(!getHideDoneColors()); };
  updateHideDoneButton(btn);
  return btn;
}

function updateHideDoneButton(btn) {
  const on = getHideDoneColors();
  btn.textContent = on ? '👁 0 Left' : '🙈 0 Left';
  btn.title = on ? 'Farben mit 0 Left wieder anzeigen' : 'Farben mit 0 Left (und ungenutzte Farben) ausblenden';
  btn.style.background = on ? 'linear-gradient(135deg, #10b981, #059669)' : 'rgba(0,0,0,0.3)';
}

// ---------------------------------------------------------------- data helpers

function colorNameOf(key) {
  const [r, g, b] = key.split(',').map(Number);
  for (let i = 1; i < colorpalette.length; i++) {
    const c = colorpalette[i].rgb;
    if (c[0] === r && c[1] === g && c[2] === b) return colorpalette[i].name;
  }
  return `rgb(${key})`;
}

// ---------------------------------------------------------------- template scanner (Pixel Finder data)
// Downloads every wplace tile that the enabled templates cover (plain fetch with a URL string, so the
// download is NOT altered by our overlay hook) and compares it with the template pixel by pixel.
// Independent of what is on screen, so it also finds pixels in areas you never scrolled to.
let scanState = { running: false, done: 0, total: 0, result: null, time: 0, error: null };
const MAX_PIXELS_PER_COLOR = 5000;

/** Waits until templates are loaded, then scans all their tiles once (startup / offline check) */
function startupScan() {
  const started = Date.now();
  const timer = setInterval(() => {
    const tm = ctx.templateManager;
    const ready = (tm?.templatesArray || []).some(t =>
      tm.isTemplateEnabled(`${t.sortID} ${t.authorID}`) && Object.keys(t.chunked || {}).length > 0);
    if (ready) {
      clearInterval(timer);
      setTimeout(() => { if (!scanState.running && !scanState.result) scanTemplates(); }, 2500);
    } else if (Date.now() - started > 3 * 60e3) {
      clearInterval(timer);
    }
  }, 2000);
}

function activeTemplateCount() {
  const tm = ctx.templateManager;
  return (tm.templatesArray || []).filter(t => tm.isTemplateEnabled(`${t.sortID} ${t.authorID}`)).length;
}

async function scanTemplates() {
  if (scanState.running) return;
  const tm = ctx.templateManager;
  scanState = { running: true, done: 0, total: 0, result: null, time: 0, error: null, templates: activeTemplateCount() };
  render();
  try {
    // Group the chunks of all enabled templates by tile
    const tiles = new Map(); // "x,y" -> [{bitmap, offX, offY}]
    for (const t of (tm.templatesArray || [])) {
      if (!tm.isTemplateEnabled(`${t.sortID} ${t.authorID}`)) continue;
      for (const [key, bitmap] of Object.entries(t.chunked || {})) {
        const [tx, ty, px, py] = key.split(',').map(Number);
        const tileKey = `${tx},${ty}`;
        if (!tiles.has(tileKey)) tiles.set(tileKey, []);
        tiles.get(tileKey).push({ bitmap, offX: px, offY: py, name: t.displayName });
      }
    }
    scanState.total = tiles.size;
    const season = pixelTracker.season || 0;
    const mult = tm.drawMult || 3;
    const half = Math.floor(mult / 2);
    const result = new Map(); // colorKey -> entry

    for (const [tileKey, chunks] of tiles) {
      const [tileX, tileY] = tileKey.split(',').map(Number);
      let real = null, realW = 1000, realH = 1000;
      let real32 = null, prev = null;
      const res = await fetch(`https://backend.wplace.live/files/s${season}/tiles/${tileX}/${tileY}.png`, { cache: 'no-store' });
      if (res.ok) {
        const blob = await res.blob();
        const bmp = await createImageBitmap(blob);
        realW = bmp.width; realH = bmp.height;
        const c = new OffscreenCanvas(realW, realH);
        const cx2 = c.getContext('2d', { willReadFrequently: true });
        cx2.drawImage(bmp, 0, 0);
        real = cx2.getImageData(0, 0, realW, realH).data;
        real32 = new Uint32Array(real.buffer);
        // Change tracking: compare with the last seen state (also from the last visit)
        prev = await pixelTracker.beginTile(`${tileX},${tileY}`, real32, realW, blob);
      } else if (res.status !== 404) {
        throw new Error(`Tile ${tileKey}: HTTP ${res.status}`);
      } // 404 = nothing painted in this tile yet -> everything missing

      for (const { bitmap, offX, offY, name } of chunks) {
        const { cols, rows, rgb } = tm.getTemplateCells(bitmap);
        let lastV = -3, e = null;
        for (let cy = 0; cy < rows; cy++) {
          const ny = offY + cy;
          if (ny >= realH) break;
          for (let cx = 0; cx < cols; cx++) {
            const nx = offX + cx;
            if (nx >= realW) break;
            const v = rgb[cy * cols + cx];
            if (v < 0) continue; // transparent / #deface
            const r = v & 255, g = (v >> 8) & 255, b = (v >> 16) & 255;
            if (v !== lastV) {
              const colorKey = `${r},${g},${b}`;
              e = result.get(colorKey);
              if (!e) { e = { colorKey, name: colorNameOf(colorKey), missing: 0, wrong: 0, required: 0, pixels: [], truncated: false }; result.set(colorKey, e); }
              lastV = v;
            }
            e.required++;
            const pi = (ny * realW + nx) * 4;
            if (prev && prev.data[pi >> 2] !== real32[pi >> 2]) {
              pixelTracker.addChange({
                tileX, tileY, px: nx, py: ny, expected: [r, g, b],
                prevRGBA: prev.data[pi >> 2], curRGBA: real32[pi >> 2],
                templateName: name, since: prev.time, offline: prev.offline
              });
            }
            let kind = null;
            if (!real || real[pi + 3] < 64) { e.missing++; kind = 'missing'; }
            else if (real[pi] !== r || real[pi + 1] !== g || real[pi + 2] !== b) { e.wrong++; kind = 'wrong'; }
            if (kind) {
              if (e.pixels.length < MAX_PIXELS_PER_COLOR) e.pixels.push({ tileX, tileY, px: nx, py: ny, kind });
              else e.truncated = true;
            }
          }
        }
        await new Promise(r => setTimeout(r, 0)); // keep the page responsive
      }
      if (real32) pixelTracker.resolveTile(tileX, tileY, real32, realW);
      pixelTracker.emit();
      scanState.done++;
      if (panel && activeTab === 'finder') render();
    }
    scanState.result = result;
    scanState.time = Date.now();
  } catch (e) {
    console.warn('[Steve Tools] scan failed', e);
    scanState.error = e.message || String(e);
  }
  scanState.running = false;
  render();
}

/** Aggregates per color: left (missing + wrong) and all known pixel positions */
function collectColorPixels() {
  const tm = ctx.templateManager;
  const result = new Map();
  if (!tm?.tileProgress) return result;
  for (const [tileKey, tile] of tm.tileProgress.entries()) {
    if (!tile?.colorBreakdown) continue;
    const [tileX, tileY] = tileKey.split(',').map(Number);
    for (const [colorKey, cb] of Object.entries(tile.colorBreakdown)) {
      let entry = result.get(colorKey);
      if (!entry) {
        entry = { colorKey, name: colorNameOf(colorKey), missing: 0, wrong: 0, required: 0, pixels: [], truncated: false };
        result.set(colorKey, entry);
      }
      entry.missing += cb.missing || 0;
      entry.wrong += cb.wrong || 0;
      entry.required += cb.required || 0;
      for (const [px, py] of (cb.missingPixels || [])) entry.pixels.push({ tileX, tileY, px, py, kind: 'missing' });
      for (const [px, py] of (cb.wrongPixels || [])) entry.pixels.push({ tileX, tileY, px, py, kind: 'wrong' });
      if ((cb.missingPixels?.length || 0) < (cb.missing || 0) || (cb.wrongPixels?.length || 0) < (cb.wrong || 0)) entry.truncated = true;
    }
  }
  return result;
}

function jumpTo(tileX, tileY, px, py, label) {
  const latLng = canvasPosToLatLng([tileX, tileY, px + 0.5, py + 0.5]);
  if (!latLng) return;
  try {
    ctx.flyTo(latLng.lat, latLng.lng, 19.5);
    ctx.overlay?.handleDisplayStatus?.(`🧭 ${label || 'Pixel'}: Tile ${tileX},${tileY} Px ${px},${py}`);
  } catch (e) {
    window.location.href = `https://wplace.live/?lat=${latLng.lat}&lng=${latLng.lng}&zoom=19.5`;
  }
}

// ---------------------------------------------------------------- panel

function buildPanel() {
  panel = document.createElement('div');
  panel.id = 'bm-steve-tools';
  panel.innerHTML = `
    <div class="bmst-head">
      <b>Steve Tools</b>
      <button class="bmst-icon" data-close title="Schließen">${ICON_CLOSE}</button>
    </div>
    <div class="bmst-tabs">
      <button data-tab="finder">Pixel Finder</button>
      <button data-tab="changes">Änderungen<span id="bmst-badge"></span></button>
      <button data-tab="display">Anzeige</button>
    </div>
    <div class="bmst-errormap bmst-setting">
      <div><b>Error Map</b><div class="bmst-hint" data-errormap-info></div></div>
      ${switchHTML('data-errormap', false, 'Error Map')}
    </div>
    <div class="bmst-body"></div>
  `;
  panel.querySelector('[data-close]').onclick = () => { panel.remove(); panel = null; };
  panel.querySelectorAll('.bmst-tabs button').forEach(b => {
    b.onclick = () => { activeTab = b.getAttribute('data-tab'); render(); };
  });
  panel.querySelector('[data-errormap]').onclick = () => { ctx.errorMap.toggle(); updateBadge(); };
  // Don't let wplace react to keys typed into our inputs
  panel.addEventListener('keydown', (e) => e.stopPropagation());
  makeDraggable(panel, panel.querySelector('.bmst-head'));
  document.body.appendChild(panel);
}

function scheduleRender(tab = 'changes') {
  updateBadge();
  if (!panel || activeTab !== tab) return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    // Don't re-render while the user is typing in one of our inputs
    if (panel && panel.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    render();
  }, tab === 'finder' ? 1000 : 400);
}

/** Shows whether the error map is on, and what it found */
function updateErrorMapBar() {
  if (!panel) return;
  const on = ctx.errorMap.isEnabled();
  panel.querySelector('[data-errormap]').setAttribute('aria-checked', String(on));
  const dot = (color) => `<i class="bmst-dot" style="background:${color}"></i>`;
  const c = on ? ctx.errorMap.getCounter() : null;
  const n = (v) => v.toLocaleString('de-DE');
  const info = c
    ? `${dot('#22c55e')}${n(c['right'])} richtig ${dot('#ef4444')}${n(c['wrong'])} falsch · ${n(c['empty'])} leer`
    : `${dot('#22c55e')}richtig ${dot('#ef4444')}falsch oder leer`;
  const out = panel.querySelector('[data-errormap-info]');
  if (out.getAttribute('data-shown') !== info) { out.innerHTML = info; out.setAttribute('data-shown', info); }
  out.title = c ? `Gezählt in ${c['tiles']} gezeichneten Tiles` : '';
}

function updateBadge() {
  updateErrorMapBar();
  const c = pixelTracker.counters;
  const problems = c['damaged'] + c['wrong'] + c['erased'];
  const badge = document.getElementById('bmst-badge');
  if (badge) badge.textContent = problems ? (problems > 999 ? '999+' : problems) : '';
  const launcher = document.getElementById('bm-button-steve-tools');
  if (launcher) {
    launcher.style.boxShadow = problems ? '0 0 0 3px #ef4444' : '';
    const paused = isTileRefreshPaused();
    const errorMap = ctx.errorMap.isEnabled();
    launcher.title = (problems ? `Steve Tools: ${problems} neue Problem-Pixel` : 'Steve Tools (Error Map, Pixel Finder, neue falsche Pixel, Anzeige)')
      + (errorMap ? ' · Error Map ist an' : '')
      + (paused ? ' · Template-Anzeige ist pausiert' : '');
    launcher.style.background = errorMap ? 'linear-gradient(135deg, #10b981 0%, #10b981 50%, #ef4444 50%, #ef4444 100%)' : '';
    // Written only when it changes: addLauncher() runs on every DOM change
    const icon = paused ? '🧰<span class="bmst-paused">⏸</span>' : '🧰';
    if (launcher.innerHTML !== icon) launcher.innerHTML = icon;
  }
}

function render() {
  if (!panel) return;
  panel.querySelectorAll('.bmst-tabs button').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === activeTab));
  updateBadge();
  const body = panel.querySelector('.bmst-body');
  const scroll = body.scrollTop;
  body.innerHTML = '';
  if (activeTab === 'finder') renderFinder(body);
  else if (activeTab === 'changes') renderChanges(body);
  else renderDisplay(body);
  body.scrollTop = scroll;
}

// ---------------------------------------------------------------- tab: Pixel Finder (feature 5)

/** Centred status panel (icon, heading, one line of text, optional button) instead of a list */
function createState({ icon, tone = '', title, text, button, onClick }) {
  const box = document.createElement('div');
  box.className = 'bmst-group bmst-state';
  box.innerHTML = `<span class="bmst-state-icon ${tone}">${icon}</span><b>${escapeHTML(title)}</b><p>${escapeHTML(text)}</p>`;
  if (button) {
    const btn = document.createElement('button');
    btn.className = 'bmst-btn primary';
    btn.textContent = button;
    btn.onclick = onClick;
    box.appendChild(btn);
  }
  return box;
}

function renderFinder(body) {
  const limit = Math.max(1, parseInt(localStorage.getItem(FINDER_LIMIT_KEY) || '10', 10) || 10);
  const top = document.createElement('div');
  top.className = 'bmst-row bmst-finder-top';
  top.innerHTML = `
    <label class="bmst-grow bmst-limit" title="Zeigt alle Farben mit weniger offenen Pixeln als hier eingestellt">Weniger als <input type="number" min="1" max="100000" value="${limit}" class="bmst-input"> offene Pixel</label>
    <button class="bmst-icon" data-act="refresh" title="Template neu scannen">${ICON_REFRESH}</button>
  `;
  const input = top.querySelector('input');
  input.onchange = () => { localStorage.setItem(FINDER_LIMIT_KEY, String(Math.max(1, parseInt(input.value, 10) || 10))); render(); };
  top.querySelector('[data-act=refresh]').onclick = () => scanTemplates();
  body.appendChild(top);

  // Start a scan automatically the first time (or if the last one is older than 2 minutes, or found no template and that changed)
  if (!scanState.running && !scanState.error && (!scanState.result || Date.now() - scanState.time > 120000
    || (!scanState.total && scanState.templates !== activeTemplateCount()))) {
    setTimeout(scanTemplates, 0);
  }
  if (scanState.running) {
    const st = createState({
      icon: ICON_SEARCH, title: 'Templates werden geprüft',
      text: scanState.total ? `${scanState.done} von ${scanState.total} Tiles` : 'Einen Moment …'
    });
    st.insertAdjacentHTML('beforeend', `<div class="bmst-progress"><i style="width:${scanState.total ? Math.round(scanState.done / scanState.total * 100) : 0}%"></i></div>`);
    body.appendChild(st);
    return;
  }
  if (scanState.error) {
    body.appendChild(createState({
      icon: ICON_ALERT, tone: 'bad', title: 'Prüfung fehlgeschlagen', text: scanState.error,
      button: 'Erneut versuchen', onClick: () => scanTemplates()
    }));
    return;
  }

  const source = scanState.result || collectColorPixels();
  const all = [...source.values()].map(c => ({ ...c, left: c.missing + c.wrong }));
  const colors = all
    .filter(c => c.left > 0 && c.left < limit)
    .sort((a, b) => a.left - b.left || a.name.localeCompare(b.name));

  const tileCount = scanState.result ? scanState.total : (ctx.templateManager?.tileProgress?.size || 0);
  if (tileCount === 0) {
    const loaded = (ctx.templateManager?.templatesArray || []).length > 0;
    body.appendChild(createState({
      icon: ICON_IMAGE, title: loaded ? 'Kein Template aktiv' : 'Kein Template geladen',
      text: loaded ? 'Schalte im Panel unter „Manage“ ein Template ein.' : 'Lade im Panel über „Upload Template“ ein Bild hoch.'
    }));
    return;
  }

  const open = all.filter(c => c.left > 0);
  const figures = document.createElement('div');
  figures.className = 'bmst-figures';
  const time = scanState.time ? new Date(scanState.time).toLocaleTimeString('de-DE', { 'hour': '2-digit', 'minute': '2-digit' }) : '';
  figures.innerHTML = `
    <span><b>${open.length}</b> von ${all.length} Farben offen</span>
    <span><b>${tileCount}</b> ${tileCount === 1 ? 'Tile' : 'Tiles'}</span>
    ${time ? `<span><b>${time}</b> Uhr</span>` : ''}
  `;
  figures.title = 'Geprüft werden alle Tiles deiner aktiven Templates direkt bei wplace, auch Bereiche, die du nicht angeschaut hast. Offen = fehlend + falsch. Die Uhrzeit ist der Stand der letzten Prüfung.';
  body.appendChild(figures);

  if (open.length === 0) {
    body.appendChild(createState({
      icon: ICON_CHECK, tone: 'good', title: 'Alles erledigt',
      text: all.length === 1 ? 'Die Farbe deines Templates ist vollständig.' : `Alle ${all.length} Farben deiner Templates sind vollständig.`
    }));
    return;
  }
  if (colors.length === 0) {
    const fewest = Math.min(...open.map(c => c.left));
    const n = fewest.toLocaleString('de-DE');
    body.appendChild(createState({
      icon: ICON_CHECK, title: `Keine Farbe unter ${limit.toLocaleString('de-DE')} Pixeln`,
      text: open.length === 1 ? `1 Farbe ist noch offen, mit ${n} ${fewest === 1 ? 'Pixel' : 'Pixeln'}.` : `${open.length} Farben sind noch offen, die kleinste mit ${n} ${fewest === 1 ? 'Pixel' : 'Pixeln'}.`,
      button: 'Nächste Farbe anzeigen',
      onClick: () => { localStorage.setItem(FINDER_LIMIT_KEY, String(fewest + 1)); render(); }
    }));
    return;
  }

  const group = document.createElement('div');
  group.className = 'bmst-group';
  for (const c of colors) group.appendChild(createFinderRow(c));
  body.appendChild(group);
}

/** One line per colour: a click unfolds its pixels, the pin jumps to the next one */
function createFinderRow(c) {
  const row = document.createElement('div');
  row.className = 'bmst-color';
  const [r, g, b] = c.colorKey.split(',').map(Number);
  const parts = [
    c.missing ? `${c.missing} ${c.missing === 1 ? 'fehlt' : 'fehlen'}` : '',
    c.wrong ? `<span class="bmst-wrong">${c.wrong} falsch</span>` : ''
  ].filter(Boolean);
  row.innerHTML = `
    <div class="bmst-color-line">
      <button class="bmst-toggle" data-act="toggle" title="${escapeHTML(c.name)}: Pixel ein- und ausklappen">
        ${ICON_CHEVRON}<span class="bmst-swatch" style="background: rgb(${r},${g},${b})"></span>
        <b>${escapeHTML(c.name)}</b><span class="bmst-hint">${parts.join(' · ')}</span>
      </button>
      <button class="bmst-icon accent" data-act="next" title="Nächster: zum nächsten Pixel dieser Farbe springen" aria-label="Nächster">${ICON_PIN}</button>
    </div>
  `;
  const jump = (i) => {
    const p = c.pixels[i];
    finderCursor.set(c.colorKey, i + 1);
    jumpTo(p.tileX, p.tileY, p.px, p.py, `${c.name} (${i + 1}/${c.pixels.length})`);
  };
  const toggle = row.querySelector('[data-act=toggle]');
  const showPixels = () => {
    const open = openColors.has(c.colorKey);
    toggle.setAttribute('aria-expanded', String(open));
    row.querySelector('.bmst-pixels')?.remove();
    if (!open) return;
    const list = document.createElement('div');
    list.className = 'bmst-pixels';
    c.pixels.forEach((p, i) => {
      const btn = document.createElement('button');
      btn.className = 'bmst-chip ' + (p.kind === 'wrong' ? 'wrong' : '');
      btn.textContent = `${p.tileX},${p.tileY} · ${p.px},${p.py}`;
      btn.title = p.kind === 'wrong' ? 'Falsche Farbe: hinspringen' : 'Fehlt: hinspringen';
      btn.onclick = () => jump(i);
      list.appendChild(btn);
    });
    if (c.truncated) {
      const more = document.createElement('span');
      more.className = 'bmst-hint';
      more.textContent = ' …weitere Pixel nicht gespeichert';
      list.appendChild(more);
    }
    row.appendChild(list);
  };
  toggle.onclick = () => {
    if (!openColors.delete(c.colorKey)) openColors.add(c.colorKey);
    showPixels();
  };
  row.querySelector('[data-act=next]').onclick = () => {
    if (c.pixels.length) jump((finderCursor.get(c.colorKey) || 0) % c.pixels.length);
  };
  showPixels();
  return row;
}

// ---------------------------------------------------------------- tab: Changes (feature 7)

// Quoted keys: looked up with dynamic strings (TYPE_INFO[ev.type]); the build mangles unquoted keys
const TYPE_INFO = {
  'damaged': { name: 'Zerstört', color: '#f87171', label: 'Zerstört (war richtig, jetzt falsch)' },
  'wrong':   { name: 'Falsch', color: '#fbbf24', label: 'Falsch gesetzt (war leer)' },
  'erased':  { name: 'Gelöscht', color: '#a78bfa', label: 'Gelöscht (war richtig, jetzt leer)' },
  'fixed':   { name: 'Richtig', color: '#4ade80', label: 'Richtig gesetzt' }
};
const typeInfo = (t) => TYPE_INFO[t] || { name: String(t), color: '#94a3b8', label: String(t) };
let changesCursor = 0;

function renderChanges(body) {
  const c = pixelTracker.counters;
  const head = document.createElement('div');
  head.className = 'bmst-stack';
  const stat = (type) => `<div class="bmst-stat" title="${typeInfo(type).label}"><b style="color:${typeInfo(type).color}">${c[type]}</b><span>${typeInfo(type).name}</span></div>`;
  const totals = [`${c['mine']} von mir`, `${c['others']} von anderen`];
  if (c['offline']) totals.push(`${c['offline']} bei geschlossener Seite`);
  if (pixelTracker.resolvedCount) totals.push(`${pixelTracker.resolvedCount} inzwischen korrigiert`);
  head.innerHTML = `
    <div class="bmst-stats">${['damaged', 'wrong', 'erased', 'fixed'].map(stat).join('')}</div>
    <div class="bmst-hint">${totals.join(' · ')}${scanState.running ? ` · Prüfe Tiles ${scanState.done}/${scanState.total} …` : ''}</div>
    <div class="bmst-row">
      <select class="bmst-input bmst-grow">
        <option value="problems">Nur Probleme</option>
        <option value="mine">Meine Fehler</option>
        <option value="others">Andere Spieler (alles)</option>
        <option value="all">Alles</option>
      </select>
      <button class="bmst-btn primary" data-act="next" title="Der Reihe nach zu den geänderten Pixeln springen">Nächster</button>
    </div>
    <div class="bmst-row">
      <button class="bmst-btn bmst-grow" data-act="lookup" title="Für bis zu 25 Pixel nachschlagen, wer sie gesetzt hat">Namen laden</button>
      <button class="bmst-btn bmst-grow" data-act="clear" title="Pixel verschwinden sonst automatisch, sobald sie wieder richtig sind">Liste leeren</button>
    </div>
    <details class="bmst-hint"${changesHelpOpen ? ' open' : ''}><summary>So funktioniert die Liste</summary>Problem-Pixel bleiben gespeichert, auch nach dem Neuladen, bis sie wieder die richtige Farbe haben. Beim Öffnen der Seite werden alle Tiles deiner Templates mit dem zuletzt gesehenen Stand verglichen. Ist etwas bei geschlossener Seite passiert, ist nur der Zeitraum bekannt. „Richtig“ zählt nur diese Sitzung.</details>
  `;
  // On click, not on "toggle": that event comes later, and a re-render in between would close the help again
  head.querySelector('summary').onclick = (e) => { changesHelpOpen = !e.currentTarget.parentElement.open; };
  const sel = head.querySelector('select');
  sel.value = changesFilter;
  sel.onchange = () => { changesFilter = sel.value; render(); };
  head.querySelector('[data-act=clear]').onclick = () => { pixelTracker.clear(); changesCursor = 0; render(); };
  head.querySelector('[data-act=next]').onclick = () => {
    const list = filteredEvents();
    if (!list.length) return;
    const i = changesCursor % list.length;
    changesCursor = i + 1;
    const ev = list[i];
    jumpTo(ev.tileX, ev.tileY, ev.px, ev.py, `${typeInfo(ev.type).label} (${i + 1}/${list.length})`);
  };
  head.querySelector('[data-act=lookup]').onclick = async (e) => {
    const btn = e.currentTarget;
    const todo = filteredEvents().filter(ev => ev.by === 'other' && !ev.painter).slice(0, 25);
    btn.disabled = true;
    for (let i = 0; i < todo.length; i++) {
      btn.textContent = `Lade ${i + 1}/${todo.length} …`;
      try { await pixelTracker.lookup(todo[i]); } catch (err) { todo[i].painter = { name: `Fehler: ${err.message}` }; }
      await new Promise(r => setTimeout(r, 400)); // be nice to the API
    }
    btn.disabled = false;
    render();
  };
  body.appendChild(head);

  const events = filteredEvents();
  if (!events.length) {
    const empty = document.createElement('div');
    empty.className = 'bmst-empty';
    empty.textContent = 'Noch keine Änderungen erkannt.';
    body.appendChild(empty);
    return;
  }

  // Summary per painter
  const byName = new Map();
  for (const ev of events) {
    const n = ev.by === 'me' ? 'Ich' : (ev.painter?.name || 'anderer Spieler (Name nicht geladen)');
    byName.set(n, (byName.get(n) || 0) + 1);
  }
  const summary = document.createElement('div');
  summary.className = 'bmst-hint';
  summary.textContent = `${events.length} Pixel · ` + [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, k]) => `${n}: ${k}`).join(' · ');
  body.appendChild(summary);

  const listBox = document.createElement('div');
  listBox.className = 'bmst-group';
  body.appendChild(listBox);
  for (const ev of events.slice(0, 300)) {
    const row = document.createElement('div');
    row.className = 'bmst-setting';
    const info = typeInfo(ev.type);
    const exp = ev.expected;
    const act = ev.actual;
    const who = ev.by === 'me'
      ? '<b>Ich</b>'
      : (ev.painter ? `<b>${escapeHTML(ev.painter.name)}</b>${ev.painter.allianceName ? ` <span class="bmst-dim">[${escapeHTML(ev.painter.allianceName)}]</span>` : ''}` : '<span class="bmst-dim">anderer Spieler</span>');
    const time = ev.painter?.time ? formatGermanDateTime(ev.painter.time)
      : (ev.offline && ev.since) ? `zwischen ${formatGermanDateTime(ev.since)} und ${formatGermanDateTime(ev.time)}`
      : `${ev.timeIsExact ? '' : '≈ '}${formatGermanDateTime(ev.time)}`;
    row.innerHTML = `
      <div class="bmst-change">
        <span class="bmst-swatch" title="Soll: ${escapeHTML(ev.expectedName)}" style="background: rgb(${exp[0]},${exp[1]},${exp[2]})"></span>
        <span class="bmst-dim">→</span>
        <span class="bmst-swatch" title="Ist: ${escapeHTML(ev.actualName)}" style="background: ${act ? `rgb(${act[0]},${act[1]},${act[2]})` : 'repeating-conic-gradient(#999 0 25%, #fff 0 50%) 50% / 6px 6px'}"></span>
      </div>
      <div>
        <div><span title="${info.label}" style="color:${info.color};font-weight:600">${info.name}</span> · ${who}</div>
        <div class="bmst-hint">${time}</div>
        <div class="bmst-hint">Tile ${ev.tileX},${ev.tileY} · Pixel ${ev.px},${ev.py}</div>
      </div>
    `;
    if (ev.by === 'other' && !ev.painter) {
      const who = document.createElement('button');
      who.className = 'bmst-icon';
      who.innerHTML = ICON_USER;
      who.title = 'Nachschlagen, wer das war';
      who.onclick = async () => {
        who.disabled = true; who.textContent = '…';
        try { await pixelTracker.lookup(ev); } catch (err) { ev.painter = { name: `Fehler: ${err.message}` }; }
        render();
      };
      row.appendChild(who);
    }
    const go = document.createElement('button');
    go.className = 'bmst-icon accent';
    go.innerHTML = ICON_PIN;
    go.title = 'Hinspringen';
    go.onclick = () => jumpTo(ev.tileX, ev.tileY, ev.px, ev.py, info.label);
    row.appendChild(go);
    listBox.appendChild(row);
  }
}

function filteredEvents() {
  const list = pixelTracker.allEvents.reverse(); // newest first
  switch (changesFilter) {
    case 'problems': return list.filter(e => e.type !== 'fixed');
    case 'mine': return list.filter(e => e.by === 'me' && e.type !== 'fixed');
    case 'others': return list.filter(e => e.by === 'other');
    default: return list;
  }
}

// ---------------------------------------------------------------- tab: Display (features 4 + 6)

function renderDisplay(body) {
  const tm = ctx.templateManager;
  const op = Math.round((tm.getWrongPixelOpacity() || 0) * 100);
  const box = document.createElement('div');
  box.className = 'bmst-stack';
  box.innerHTML = `
    <div class="bmst-caption">Karte</div>
    <div class="bmst-group">
      <div class="bmst-setting">
        <div><b>Template-Anzeige pausieren</b><div class="bmst-hint">Spart Leistung, wenn die Karte ruckelt. Neu gesetzte Pixel siehst du erst danach.</div></div>
        ${switchHTML('data-pause', isTileRefreshPaused(), 'Template-Anzeige pausieren')}
      </div>
      <div class="bmst-setting">
        <div><b>Pipette bevorzugt Template-Farbe</b><div class="bmst-hint">Sonst nimmt sie die Farbe auf der Leinwand.</div></div>
        ${switchHTML('data-picker', tm.getPickerPreferTemplate(), 'Pipette bevorzugt Template-Farbe')}
      </div>
      <div class="bmst-setting stacked">
        <div><b>Falsche Pixel im Template</b><div class="bmst-hint">Sichtbarkeit von Pixeln mit falscher Farbe.</div></div>
        <div class="bmst-row">
          <input type="range" data-op-range min="0" max="100" step="5" value="${op}" aria-label="Sichtbarkeit falscher Pixel">
          <span class="bmst-value" data-val>${op}%</span>
        </div>
        <div class="bmst-segments">
          <button data-op="100">Normal</button><button data-op="30">Abdunkeln</button><button data-op="0">Ausblenden</button>
        </div>
      </div>
    </div>
    <div class="bmst-caption">Panel</div>
    <div class="bmst-group">
      <div class="bmst-setting">
        <div><b>Fertige Farben ausblenden</b><div class="bmst-hint">Farben mit 0 Left im Color Filter.</div></div>
        ${switchHTML('data-hide-done', getHideDoneColors(), 'Fertige Farben ausblenden')}
      </div>
      <div class="bmst-setting stacked">
        <b>Panel-Größe</b>
        <div class="bmst-row">
          <input type="range" data-scale min="${PANEL_SCALE_MIN}" max="${PANEL_SCALE_MAX}" step="5" value="${getPanelScale()}" aria-label="Panel-Größe">
          <span class="bmst-value" data-scale-val>${getPanelScale()}%</span>
          <button class="bmst-btn" data-scale-reset>Zurücksetzen</button>
        </div>
      </div>
    </div>
    <div class="bmst-caption">Hilfe</div>
    <div class="bmst-group">
      <div class="bmst-setting">
        <div><b>Version ${getInstalledVersion()}</b><div class="bmst-hint" data-upd-out>Updates werden automatisch gesucht.</div></div>
        <button class="bmst-btn" data-upd-check>Nach Updates suchen</button>
      </div>
      <div class="bmst-setting stacked">
        <div><b>Pixel-Diagnose</b><div class="bmst-hint">Klick auf der Karte auf einen Pixel, der falsch aussieht, und dann auf „Analysieren“.</div></div>
        <div class="bmst-row"><button class="bmst-btn bmst-grow" data-diag>Analysieren</button><button class="bmst-btn bmst-grow" data-diag-copy>Text kopieren</button></div>
        <textarea class="bmst-input" data-diag-out readonly style="width:100%;height:150px;font:11px monospace;display:none"></textarea>
      </div>
    </div>
  `;
  box.querySelector('[data-pause]').onclick = () => toggleTemplatePause();
  const diagOut = box.querySelector('[data-diag-out]');
  box.querySelector('[data-diag]').onclick = async () => {
    diagOut.style.display = 'block';
    const p = tm.lastClickedPixel;
    if (!p || p.length < 4) { diagOut.value = 'Erst auf der Karte einen Pixel anklicken (so dass wplace die Pixel-Info anzeigt).'; return; }
    diagOut.value = 'Analysiere …';
    try { diagOut.value = `Steve Marble v${GM_info?.script?.version || '?'}\n` + await tm.diagnosePixel(p); } catch (e) { diagOut.value = `Fehler: ${e.message}`; }
  };
  box.querySelector('[data-diag-copy]').onclick = async () => {
    diagOut.style.display = 'block';
    try { await navigator.clipboard.writeText(diagOut.value); } catch (_) { diagOut.select(); document.execCommand('copy'); }
  };
  const updOut = box.querySelector('[data-upd-out]');
  box.querySelector('[data-upd-check]').onclick = async () => {
    updOut.textContent = 'Suche …';
    try {
      const r = await checkForUpdate();
      if (r.update) {
        updOut.innerHTML = `Neue Version <b>v${r.latest}</b> verfügbar. <button class="bmst-btn primary" data-upd-go>Jetzt updaten</button>`;
        updOut.querySelector('[data-upd-go]').onclick = () => openUpdate();
      } else {
        updOut.textContent = `Du hast die neueste Version (v${r.installed}${r.latest ? `, online: v${r.latest}` : ''}).`;
      }
    } catch (e) {
      updOut.textContent = `Prüfen fehlgeschlagen: ${e.message}`;
    }
  };
  const scaleRange = box.querySelector('[data-scale]');
  const scaleVal = box.querySelector('[data-scale-val]');
  scaleRange.oninput = () => { scaleVal.textContent = `${setPanelScale(scaleRange.value)}%`; };
  box.querySelector('[data-scale-reset]').onclick = () => { scaleRange.value = setPanelScale(100); scaleVal.textContent = '100%'; };
  const pickerBox = box.querySelector('[data-picker]');
  pickerBox.onclick = () => {
    const on = !tm.getPickerPreferTemplate();
    tm.setPickerPreferTemplate(on);
    pickerBox.setAttribute('aria-checked', String(on));
  };
  const range = box.querySelector('[data-op-range]');
  const val = box.querySelector('[data-val]');
  const show = (v) => {
    val.textContent = `${v}%`;
    box.querySelectorAll('[data-op]').forEach(b => b.classList.toggle('active', Number(b.getAttribute('data-op')) === Number(v)));
  };
  show(op);
  const apply = (v) => {
    tm.setWrongPixelOpacity(v);
    show(v);
    range.value = v;
    reloadMapTiles();
  };
  range.oninput = () => show(range.value);
  range.onchange = () => apply(Number(range.value));
  box.querySelectorAll('[data-op]').forEach(b => { b.onclick = () => apply(Number(b.getAttribute('data-op'))); });
  box.querySelector('[data-hide-done]').onclick = () => setHideDoneColors(!getHideDoneColors());
  body.appendChild(box);
}

/** Makes maplibre download the wplace tiles again so our changes become visible immediately */
export function reloadMapTiles() {
  try {
    const map = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window)['bmmap'];
    // NOTE: maplibre API names MUST be quoted (the build mangles unquoted property names)
    if (!map || typeof map['getStyle'] !== 'function') return false;
    const sources = map['getStyle']()?.['sources'] || {};
    let reloaded = 0;
    for (const id of Object.keys(sources)) {
      const src = sources[id];
      const tiles = src?.['tiles'];
      if (src?.['type'] === 'raster' && Array.isArray(tiles) && tiles.some(t => String(t).includes('/tiles/'))) {
        const source = map['getSource'](id);
        if (source && typeof source['setTiles'] === 'function') { source['setTiles']([...tiles]); reloaded++; }
      }
    }
    if (reloaded && typeof map['triggerRepaint'] === 'function') map['triggerRepaint']();
    return reloaded > 0;
  } catch (e) {
    console.warn('[Steve Tools] could not reload tiles', e);
    return false;
  }
}

// ---------------------------------------------------------------- misc

function makeDraggable(el, handle) {
  let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, select, input')) return;
    dragging = true;
    const r = el.getBoundingClientRect();
    sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    el.style.left = `${Math.max(0, ox + e.clientX - sx)}px`;
    el.style.top = `${Math.max(0, oy + e.clientY - sy)}px`;
    el.style.right = 'auto';
  });
  handle.addEventListener('pointerup', () => { dragging = false; });
}

function injectStyles() {
  if (document.getElementById('bm-steve-tools-styles')) return;
  const s = document.createElement('style');
  s.id = 'bm-steve-tools-styles';
  s.textContent = `
    /* Feature 4: hide colors with 0 left (and unused colors) */
    .bm-hide-done #bm-color-filter-overlay [data-color-item][data-missing-count="0"],
    .bm-hide-done #bm-color-filter-overlay .bmcf-card[data-color-item]:not([data-missing-count]),
    .bm-hide-done #bm-color-filter-overlay .bmcf-list-item[data-color-item]:not([data-missing-count]),
    .bm-hide-done .bmcf-compact-item[data-remaining="0"] { display: none !important; }

    #bm-steve-tools {
      position: fixed; top: 70px; right: 16px; width: 380px; max-width: calc(100vw - 24px); max-height: 75vh; overflow: hidden;
      z-index: 10001; display: flex; flex-direction: column; background: linear-gradient(135deg, #0f172a, #1e293b); color: #f1f5f9;
      border: 1px solid #334155; border-radius: 16px; box-shadow: 0 25px 50px -12px rgba(0,0,0,.7);
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 1.4;
    }
    #bm-button-steve-tools { position:relative; }
    .bmst-paused { position:absolute; top:-6px; right:-6px; width:20px; height:20px; border-radius:50%; background:#f59e0b; color:#111827; font-size:11px; line-height:20px; text-align:center; }

    /* frame */
    #bm-steve-tools * { box-sizing:border-box; }
    #bm-steve-tools b { font-weight:600; }
    #bm-steve-tools button { cursor:pointer; font-family:inherit; }
    #bm-steve-tools :is(button, input, select, summary):focus-visible { outline:2px solid #60a5fa; outline-offset:1px; }
    #bm-steve-tools .bmst-head { display:flex; align-items:center; justify-content:space-between; padding:12px 12px 8px 16px; cursor:move; user-select:none; touch-action:none; }
    #bm-steve-tools .bmst-head b { font-size:16px; font-weight:700; }
    #bm-steve-tools :is(.bmst-tabs, .bmst-segments) { display:flex; gap:2px; padding:3px; background:#0b1222; border-radius:10px; }
    #bm-steve-tools .bmst-tabs { flex:none; margin:0 16px 12px; }
    #bm-steve-tools :is(.bmst-tabs, .bmst-segments) button { flex:1 1 auto; display:flex; align-items:center; justify-content:center; gap:6px; padding:6px 8px; border:none; border-radius:8px; background:none; color:#94a3b8; font-size:13px; white-space:nowrap; transition:background-color .15s, color .15s; }
    #bm-steve-tools :is(.bmst-tabs, .bmst-segments) button:hover { color:#f1f5f9; }
    #bm-steve-tools :is(.bmst-tabs, .bmst-segments) button.active { background:#334155; color:#fff; font-weight:600; }
    #bmst-badge { min-width:18px; padding:0 5px; border-radius:9px; background:#dc2626; color:#fff; font-size:11px; font-weight:600; line-height:18px; text-align:center; }
    #bmst-badge:empty { display:none; }
    #bm-steve-tools .bmst-errormap.bmst-setting { flex:none; border-block:1px solid #334155; padding-inline:16px; }
    #bm-steve-tools .bmst-body { overflow-y:auto; padding:12px 16px 16px; display:flex; flex-direction:column; gap:10px; scrollbar-width:thin; scrollbar-color:#475569 transparent; }

    /* layout */
    #bm-steve-tools .bmst-stack { display:flex; flex-direction:column; gap:10px; }
    #bm-steve-tools .bmst-row { display:flex; align-items:center; gap:8px; }
    #bm-steve-tools .bmst-grow { flex:1 1 0; min-width:0; }
    #bm-steve-tools .bmst-caption { margin:4px 0 -4px; color:#94a3b8; font-size:12px; font-weight:600; }
    #bm-steve-tools .bmst-group { background:rgba(51,65,85,.35); border:1px solid #334155; border-radius:12px; }
    #bm-steve-tools .bmst-setting { display:flex; align-items:center; gap:12px; padding:10px 12px; }
    #bm-steve-tools .bmst-setting > div:not([class]) { flex:1 1 0; min-width:0; }
    #bm-steve-tools .bmst-setting.stacked { flex-direction:column; align-items:stretch; gap:8px; }
    #bm-steve-tools .bmst-setting.stacked > div:not([class]) { flex:none; }
    #bm-steve-tools .bmst-setting + .bmst-setting { border-top:1px solid #334155; }

    /* texts */
    #bm-steve-tools .bmst-hint { color:#94a3b8; font-size:12px; }
    #bm-steve-tools .bmst-dim { color:#94a3b8; }
    #bm-steve-tools .bmst-empty { color:#94a3b8; text-align:center; padding:24px 12px; }
    #bm-steve-tools .bmst-value { min-width:38px; text-align:right; font-variant-numeric:tabular-nums; }
    #bm-steve-tools summary { cursor:pointer; }
    #bm-steve-tools .bmst-dot { display:inline-block; width:8px; height:8px; margin-right:5px; border-radius:50%; }
    #bm-steve-tools .bmst-dot:not(:first-child) { margin-left:8px; }

    /* controls */
    #bm-steve-tools .bmst-btn { min-height:32px; padding:4px 12px; border:1px solid #475569; border-radius:8px; background:#334155; color:#f1f5f9; font-size:12px; white-space:nowrap; transition:filter .15s; }
    #bm-steve-tools .bmst-btn.primary { background:#2190ED; border-color:#2190ED; color:#fff; font-weight:600; }
    #bm-steve-tools .bmst-btn:hover { filter:brightness(1.15); }
    #bm-steve-tools .bmst-btn:disabled { opacity:.6; cursor:wait; }
    #bm-steve-tools .bmst-icon { flex:none; display:flex; align-items:center; justify-content:center; width:32px; height:32px; padding:0; border:none; border-radius:8px; background:none; color:#94a3b8; transition:background-color .15s, color .15s; }
    #bm-steve-tools .bmst-icon:hover { background:#334155; color:#fff; }
    #bm-steve-tools .bmst-icon.accent { color:#60a5fa; }
    #bm-steve-tools .bmst-input { min-height:32px; padding:4px 8px; border:1px solid #475569; border-radius:8px; background:#0f172a; color:#f1f5f9; font-size:13px; }
    #bm-steve-tools input[type=range] { flex:1 1 0; min-width:0; accent-color:#2190ED; }
    #bm-steve-tools .bmst-switch { flex:none; position:relative; width:40px; height:24px; padding:0; border:none; border-radius:12px; background:#475569; transition:background-color .2s; }
    #bm-steve-tools .bmst-switch::after { content:''; position:absolute; left:3px; top:3px; width:18px; height:18px; border-radius:50%; background:#fff; transition:transform .2s; }
    #bm-steve-tools .bmst-switch[aria-checked="true"] { background:#2190ED; }
    #bm-steve-tools .bmst-switch[aria-checked="true"]::after { transform:translateX(16px); }
    #bm-steve-tools .bmst-progress { height:4px; margin-top:12px; border-radius:2px; background:#334155; overflow:hidden; }
    #bm-steve-tools .bmst-progress i { display:block; height:100%; background:#2190ED; }

    /* lists */
    #bm-steve-tools .bmst-swatch { flex:none; display:inline-block; width:16px; height:16px; border:1px solid rgba(255,255,255,.3); border-radius:4px; }
    #bm-steve-tools .bmst-finder-top { margin-block:-4px -6px; }
    #bm-steve-tools .bmst-limit { white-space:nowrap; }
    #bm-steve-tools .bmst-limit input { width:56px; min-height:28px; padding:2px 4px; margin:0 2px; text-align:center; }
    #bm-steve-tools .bmst-figures { flex:none; display:flex; justify-content:space-between; gap:8px; color:#cbd5e1; font-size:12px; white-space:nowrap; font-variant-numeric:tabular-nums; }
    #bm-steve-tools .bmst-figures b { color:#fff; font-size:13px; }
    #bm-steve-tools .bmst-state { display:flex; flex-direction:column; align-items:center; gap:4px; padding:20px 16px; text-align:center; }
    #bm-steve-tools .bmst-state > b { color:#fff; font-size:14px; }
    #bm-steve-tools .bmst-state p { margin:0; text-wrap:balance; color:#cbd5e1; overflow-wrap:anywhere; }
    #bm-steve-tools .bmst-state .bmst-btn { margin-top:10px; }
    #bm-steve-tools .bmst-state .bmst-progress { width:100%; }
    #bm-steve-tools .bmst-state-icon { display:flex; align-items:center; justify-content:center; width:36px; height:36px; margin-bottom:6px; border-radius:50%; background:rgba(33,144,237,.18); color:#60a5fa; }
    #bm-steve-tools .bmst-state-icon svg { width:20px; height:20px; }
    #bm-steve-tools .bmst-state-icon.good { background:rgba(34,197,94,.18); color:#4ade80; }
    #bm-steve-tools .bmst-state-icon.bad { background:rgba(239,68,68,.18); color:#f87171; }
    #bm-steve-tools .bmst-color + .bmst-color { border-top:1px solid #334155; }
    #bm-steve-tools .bmst-color-line { display:flex; align-items:center; padding-right:4px; }
    #bm-steve-tools .bmst-color-line .bmst-icon { width:28px; height:28px; }
    #bm-steve-tools .bmst-toggle { flex:1 1 0; min-width:0; min-height:30px; display:flex; align-items:center; gap:8px; padding:0 4px 0 8px; border:none; background:none; color:#f1f5f9; font-size:13px; text-align:left; }
    #bm-steve-tools .bmst-toggle svg { flex:none; width:12px; height:12px; color:#94a3b8; transition:transform .15s; }
    #bm-steve-tools .bmst-toggle[aria-expanded="true"] svg { transform:rotate(90deg); }
    #bm-steve-tools .bmst-toggle b { flex:1 1 0; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    #bm-steve-tools .bmst-toggle .bmst-hint { flex:none; white-space:nowrap; }
    #bm-steve-tools .bmst-wrong { color:#fca5a5; }
    #bm-steve-tools .bmst-color .bmst-pixels { padding:2px 8px 8px 28px; }
    #bm-steve-tools .bmst-pixels { display:flex; flex-wrap:wrap; gap:6px; }
    #bm-steve-tools .bmst-chip { padding:3px 8px; border:1px solid #475569; border-radius:6px; background:none; color:#cbd5e1; font-size:12px; font-variant-numeric:tabular-nums; }
    #bm-steve-tools .bmst-chip.wrong { border-color:#b91c1c; color:#fca5a5; }
    #bm-steve-tools .bmst-chip:hover { background:#2190ED; border-color:#2190ED; color:#fff; }
    #bm-steve-tools .bmst-stats { display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; }
    #bm-steve-tools .bmst-stat { display:flex; flex-direction:column; align-items:center; padding:8px 4px; border:1px solid #334155; border-radius:12px; background:rgba(51,65,85,.35); }
    #bm-steve-tools .bmst-stat b { font-size:18px; font-weight:700; line-height:1.2; font-variant-numeric:tabular-nums; }
    #bm-steve-tools .bmst-stat span { color:#94a3b8; font-size:12px; }
    #bm-steve-tools .bmst-change { display:flex; align-items:center; gap:4px; }
  `;
  document.head.appendChild(s);
}
