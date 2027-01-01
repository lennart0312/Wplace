/** Steve Marble: checks GitHub for a newer version and shows an update notice in the panel.
 * Clicking it opens the script URL; Tampermonkey then shows its install/update page.
 * @since 1.3.2 (Steve Marble)
 */

const FALLBACK_URL = 'https://raw.githubusercontent.com/lennart0312/Wplace/main/dist/SteveMarble.user.js';
const CHECK_EVERY_MS = 30 * 60 * 1000;

/** URL the script updates from (the @downloadURL / @updateURL of the installed script) */
export function getUpdateUrl() {
  try {
    const s = GM_info?.['script'];
    return s?.['downloadURL'] || s?.['updateURL'] || FALLBACK_URL;
  } catch (_) {
    return FALLBACK_URL;
  }
}

export function getInstalledVersion() {
  try { return String(GM_info?.['script']?.['version'] || '0'); } catch (_) { return '0'; }
}

/** Compares "1.3.10" style versions. @returns {number} >0 if a is newer than b */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Reads the @version of the published script. @returns {Promise<string|null>} */
export async function fetchLatestVersion() {
  const url = `${getUpdateUrl()}?t=${Date.now()}`; // query string skips GitHub's CDN cache
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Only the meta block is needed; it is at the very top
  const text = (await res.text()).slice(0, 4000);
  const m = text.match(/@version\s+([0-9][0-9.]*)/);
  return m ? m[1] : null;
}

let latestKnown = null;

/** Opens the install page of the newest version (Tampermonkey takes over) */
export function openUpdate() {
  window.open(getUpdateUrl(), '_blank', 'noopener');
}

/** Shows or removes the update notice: a quiet card at the bottom of the panel, plus a dot on the logo
 * that is also visible while the panel is minimized */
function renderUpdateNotice() {
  const logo = document.querySelector('#bm-title-container img');
  const actions = document.getElementById('bm-contain-buttons-action');
  if (!logo || !actions) return;
  let card = document.getElementById('steve-update');
  let dot = document.getElementById('steve-update-dot');
  const hasUpdate = latestKnown && compareVersions(latestKnown, getInstalledVersion()) > 0;
  if (!hasUpdate) { card?.remove(); dot?.remove(); return; }

  injectStyles();
  if (!card) {
    card = document.createElement('button');
    card.id = 'steve-update';
    card.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>
      <span class="steve-update-text">Version <b></b> verfügbar</span>
      <span class="steve-update-action">Installieren</span>`;
    card.onclick = (e) => { e.stopPropagation(); openUpdate(); };
    actions.after(card);
  }
  if (!dot) {
    dot = document.createElement('span');
    dot.id = 'steve-update-dot';
    logo.after(dot);
  }
  const version = card.querySelector('b');
  if (version.textContent !== latestKnown) version.textContent = latestKnown;
  card.title = `Installiert: v${getInstalledVersion()} – Klick öffnet die Tampermonkey-Update-Seite. Danach wplace neu laden.`;
  // The minimized panel is only ~70px wide: only the dot fits
  card.style.display = document.getElementById('bm-overlay').getBoundingClientRect().width < 140 ? 'none' : '';
}

function injectStyles() {
  if (document.getElementById('steve-update-styles')) return;
  const style = document.createElement('style');
  style.id = 'steve-update-styles';
  style.textContent = `
    #bm-overlay #steve-update { width:100%; margin-top:8px; padding:8px 10px; gap:8px; justify-content:flex-start; border:1px solid #334155; border-radius:8px;
      background:rgba(15,23,42,.6); color:#cbd5e1; font-size:12px; line-height:16px; cursor:pointer; transition:border-color .2s, background-color .2s; }
    #bm-overlay #steve-update:hover, #bm-overlay #steve-update:focus-visible { border-color:#3b82f6; background:rgba(30,58,138,.35); }
    #steve-update svg { flex:none; color:#60a5fa; }
    #steve-update b { color:#f1f5f9; font-weight:600; }
    #steve-update .steve-update-text { flex:1; text-align:left; overflow:hidden; text-overflow:ellipsis; }
    #steve-update .steve-update-action { color:#60a5fa; font-weight:600; }
    /* Takes no room itself (the margin eats the gap of the title row), the dot hangs at the corner of the logo */
    #steve-update-dot { position:relative; align-self:flex-start; width:0; margin-left:-.5rem; }
    #steve-update-dot::before { content:''; position:absolute; left:-6px; top:-3px; width:10px; height:10px; border-radius:50%; background:#3b82f6; border:2px solid #0f172a; box-sizing:border-box; pointer-events:none; }
  `;
  document.head.appendChild(style);
}

/** Checks now. @returns {Promise<{installed: string, latest: string|null, update: boolean}>} */
export async function checkForUpdate() {
  const latest = await fetchLatestVersion();
  if (latest) latestKnown = latest;
  renderUpdateNotice();
  return { installed: getInstalledVersion(), latest, update: !!latest && compareVersions(latest, getInstalledVersion()) > 0 };
}

/** Checks a few seconds after start and then every 30 minutes */
export function initUpdateChecker() {
  const run = () => checkForUpdate().catch(e => console.warn('Steve Marble update check failed:', e?.message || e));
  setTimeout(run, 5000);
  setInterval(run, CHECK_EVERY_MS);
  setInterval(renderUpdateNotice, 2000); // follows minimize/maximize of the panel
}
