/** @file Home button: remembers one place on the canvas and jumps back to it with one click.
 * The place is stored in the userscript storage and in localStorage, so it survives reloads and updates.
 *
 * NOTE: maplibre names MUST be quoted (the build mangles unquoted property names).
 * The "steve-home" names are on purpose not "bm-", so the CSS mangler leaves them alone.
 * @since 1.8.0 (Steve Marble)
 */

import { lngLatToPixel } from './templateEditor.js';
import { canvasPosToLatLng } from './utils.js';

const STORE_KEY = 'steveHome'; // JSON array [tile x, tile y, pixel x, pixel y, zoom]
const DEFAULT_ZOOM = 16;
const LIMITS = [2047, 2047, 999, 999];

const getMap = () => (typeof unsafeWindow !== 'undefined' ? unsafeWindow : window)['bmmap'];

function isValidHome(v) {
  return Array.isArray(v) && v.length === 5 && LIMITS.every((max, i) => Number.isInteger(v[i]) && v[i] >= 0 && v[i] <= max) && Number.isFinite(v[4]);
}

/** @returns {number[]|null} [tile x, tile y, pixel x, pixel y, zoom], null = not set yet */
export function getHome() {
  for (const read of [() => GM_getValue(STORE_KEY, null), () => localStorage.getItem(STORE_KEY)]) {
    try {
      const home = JSON.parse(read());
      if (isValidHome(home)) return home;
    } catch (_) {}
  }
  return null;
}

function saveHome(home) {
  const json = JSON.stringify(home);
  try { GM_setValue(STORE_KEY, json); } catch (_) {}
  try { localStorage.setItem(STORE_KEY, json); } catch (_) {}
}

/** Jumps to the home location. Without one, the dialog to set it opens instead.
 * @param {Object} options - see openHomeDialog()
 */
export function goHome(options) {
  const home = getHome();
  if (!home) { openHomeDialog(options); return; }
  const { lat, lng } = canvasPosToLatLng([home[0], home[1], home[2] + 0.5, home[3] + 0.5]);
  options.flyTo(lat, lng, home[4]);
}

/** Dialog to set or change the home location
 * @param {Object} options
 * @param {(lat: number, lng: number, zoom: number) => void} options.flyTo
 * @param {() => number[]} options.getSelectedPixel - pixel the user clicked last
 * @param {(text: string) => void} options.onStatus
 * @param {() => void} options.onChange - the home location was saved
 */
export function openHomeDialog(options) {
  document.getElementById('steve-home-dialog')?.remove();
  injectStyles();
  const home = getHome();
  const dialog = document.createElement('div');
  dialog.id = 'steve-home-dialog';
  dialog.innerHTML = `
    <form novalidate tabindex="-1">
      <b>🏠 Home ${home ? 'ändern' : 'festlegen'}</b>
      <span class="steve-home-hint">Der Home-Knopf springt immer zu diesem Ort, bis du ihn hier änderst.</span>
      <div class="steve-home-row">
        ${['Tile X', 'Tile Y', 'Pixel X', 'Pixel Y'].map((label, i) => `<label>${label}<input type="number" inputmode="numeric" min="0" max="${LIMITS[i]}" step="1" required></label>`).join('')}
      </div>
      <div class="steve-home-row">
        <button type="button" data-view title="Mitte und Zoom der Karte übernehmen">🎯 Aktuelle Ansicht</button>
        <button type="button" data-pick title="Zuletzt angeklickten Pixel übernehmen">📍 Angeklickter Pixel</button>
      </div>
      <span class="steve-home-hint" data-message></span>
      <div class="steve-home-row">
        <button type="button" data-cancel>Abbrechen</button>
        <button type="submit" class="steve-home-primary">Speichern</button>
      </div>
    </form>`;
  const $ = (selector) => dialog.querySelector(selector);
  const inputs = [...dialog.querySelectorAll('input')];
  const message = $('[data-message]');
  let zoom = DEFAULT_ZOOM;

  const fill = (values, newZoom = DEFAULT_ZOOM) => {
    inputs.forEach((input, i) => { input.value = values[i]; });
    zoom = newZoom;
    message.textContent = '';
  };
  const getPicked = () => {
    const picked = (options.getSelectedPixel() ?? []).map(Number);
    return picked.length === 4 && picked.every(Number.isFinite) ? picked : null;
  };
  const useView = () => {
    try {
      const map = getMap();
      const center = map['getCenter']();
      const [x, y] = lngLatToPixel(center['lng'], center['lat']).map(v => Math.min(2047999, Math.max(0, Math.floor(v))));
      fill([Math.floor(x / 1000), Math.floor(y / 1000), x % 1000, y % 1000], Math.round(map['getZoom']() * 100) / 100);
      return true;
    } catch (_) { return false; }
  };

  if (home) fill(home, home[4]);
  else if (getPicked()) fill(getPicked());
  else useView();

  // A typed place has nothing to do with the zoom of the view that was taken over before
  inputs.forEach(input => input.addEventListener('input', () => { zoom = DEFAULT_ZOOM; message.textContent = ''; }));
  $('[data-view]').onclick = () => { if (!useView()) message.textContent = 'Die Karte wurde nicht gefunden.'; };
  $('[data-pick]').onclick = () => {
    const picked = getPicked();
    if (picked) fill(picked); else message.textContent = 'Klick zuerst auf einen Pixel auf der Karte.';
  };
  $('[data-cancel]').onclick = () => dialog.remove();
  dialog.addEventListener('pointerdown', (e) => { if (e.target === dialog) dialog.remove(); });
  // Keep wplace's keyboard shortcuts away from the inputs
  dialog.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') dialog.remove(); });
  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const values = [...inputs.map(input => input.value.trim() === '' ? NaN : Number(input.value)), zoom];
    if (!isValidHome(values)) { message.textContent = 'Ungültige Koordinaten: Tile 0–2047, Pixel 0–999.'; return; }
    saveHome(values);
    dialog.remove();
    options.onChange();
    options.onStatus(`🏠 Home gespeichert: Tile ${values[0]}, ${values[1]} · Pixel ${values[2]}, ${values[3]}`);
  });
  document.body.appendChild(dialog);
  $('form').focus(); // so that Esc works, without opening the keyboard on phones
}

function injectStyles() {
  if (document.getElementById('steve-home-styles')) return;
  const style = document.createElement('style');
  style.id = 'steve-home-styles';
  style.textContent = `
    #steve-home-dialog { position:fixed; inset:0; z-index:10002; display:flex; align-items:center; justify-content:center; background:rgba(0,0,0,.5);
      font:14px 'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
    #steve-home-dialog form { width:340px; max-width:calc(100vw - 24px); box-sizing:border-box; outline:none; padding:16px; display:flex; flex-direction:column; gap:10px;
      background:#1e293b; color:#f1f5f9; border:1px solid #334155; border-radius:14px; box-shadow:0 20px 40px rgba(0,0,0,.55); }
    #steve-home-dialog .steve-home-hint { color:#94a3b8; font-size:12px; line-height:1.35; }
    #steve-home-dialog [data-message] { color:#fca5a5; }
    #steve-home-dialog [data-message]:empty { display:none; }
    #steve-home-dialog .steve-home-row { display:flex; gap:6px; }
    #steve-home-dialog label { flex:1 1 0; min-width:0; color:#94a3b8; font-size:11px; }
    #steve-home-dialog input { width:100%; box-sizing:border-box; margin-top:2px; padding:6px 4px; text-align:center; font-size:14px; background:#0f172a; color:#f1f5f9; border:1px solid #475569; border-radius:6px; appearance:textfield; -moz-appearance:textfield; }
    #steve-home-dialog input::-webkit-inner-spin-button { display:none; }
    #steve-home-dialog button { flex:1 1 auto; padding:8px; background:#334155; color:#f1f5f9; border:1px solid #475569; border-radius:6px; cursor:pointer; font-size:12px; white-space:nowrap; }
    #steve-home-dialog button:hover { filter:brightness(1.15); }
    #steve-home-dialog button.steve-home-primary { background:linear-gradient(135deg,#3b82f6,#2563eb); border-color:#2563eb; font-weight:600; }
  `;
  document.head.appendChild(style);
}
