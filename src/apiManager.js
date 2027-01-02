/** ApiManager class for handling API requests, responses, and interactions.
 * Note: Fetch spying is done in main.js, not here.
 * @class ApiManager
 * @since 0.11.1
 */

import TemplateManager from "./templateManager.js";
import { numberToEncoded, serverTPtoDisplayTP, debugLog, formatGermanDateTime } from "./utils.js";
import { notifyCanvasChange } from "./tileManager.js";
import pixelTracker from "./pixelTracker.js";
import { switchIcon } from "./icons.js";

// wplace store: one pack costs 500 droplets and gives +30 paint charges or +5 max. charges
const DROPLETS_PER_PACK = 500;
const PAINT_CHARGES_PER_PACK = 30;
const MAX_CHARGES_PER_PACK = 5;

// Id per delivered tile Blob: the tile cache hands out the same Blob object for an unchanged tile,
// so an unchanged tile keeps its id (used to skip re-uploading it to the GPU, see main.js)
const tileBlobIds = new WeakMap();
let tileBlobIdCounter = 0;

export default class ApiManager {

  /** Constructor for ApiManager class
   * @param {TemplateManager} templateManager 
   * @since 0.11.34
   */
  constructor(templateManager) {
    this.templateManager = templateManager;
    this.disableAll = false; // Should the entire userscript be disabled?
    this.coordsTilePixel = []; // Contains the last detected tile/pixel coordinate pair requested
    this.templateCoordsTilePixel = []; // Contains the last "enabled" template coords

    this.droplets = null; // Droplets of the user, null = not logged in yet
    this.dropletsAsMaxCharges = false; // Droplets line: show max. charges instead of paint charges (not saved, every start begins with paint charges)
    this.extraColorsBitmap = null; // Unlocked premium colors, null = not logged in yet
  }

  /** Determines if the spontaneously recieved response is something we want.
   * Otherwise, we can ignore it.
   * Note: Due to aggressive compression, make your calls like `data['jsonData']['name']` instead of `data.jsonData.name`
   * 
   * @param {Overlay} overlay - The Overlay class instance
   * @since 0.11.1
  */
  spontaneousResponseListener(overlay) {

    // Triggers whenever a message is sent
    window.addEventListener('message', async (event) => {

      const data = event.data; // The data of the message
      const dataJSON = data['jsonData']; // The JSON response, if any

      // Handle canvas change notifications
      if (data['source'] === 'blue-marble-canvas-change') {
        debugLog('[Canvas Change] Detected pixel placement request:', data['method'], data['endpoint']);
        notifyCanvasChange();
        if (data['body'] && data['ok'] !== false) {
          pixelTracker.recordOwnPaint(data['endpoint'], data['body']); // remember which pixels WE placed
        }
        return;
      }

      // Kills itself if the message was not intended for Blue Marble
      if (!(data && data['source'] === 'blue-marble')) {return;}

      // Kills itself if the message has no endpoint (intended for Blue Marble, but not this function)
      if (!data['endpoint']) {return;}

      // Trims endpoint to the second to last non-number, non-null directoy.
      // E.g. "wplace.live/api/pixel/0/0?payload" -> "pixel"
      // E.g. "wplace.live/api/files/s0/tiles/0/0/0.png" -> "tiles"
      const endpointText = data['endpoint']?.split('?')[0].split('/').filter(s => s && isNaN(Number(s))).filter(s => s && !s.includes('.')).pop();

      debugLog(`Blue Marble: Recieved message about "${endpointText}"`);

      // Each case is something that Blue Marble can use from the fetch.
      // For instance, if the fetch was for "me", we can update the overlay stats
      switch (endpointText) {

        case 'me': // Request to retrieve user data

          { // wplace also calls other endpoints ending in "/me" (e.g. "/store/catalog/me").
            // Only the real "/me" user-data response may update the panel, otherwise
            // username/droplets get overwritten with undefined/NaN.
            const mePath = data['endpoint'].split('?')[0].replace(/\/+$/, '');
            const meParent = mePath.split('/').slice(-2, -1)[0] || '';
            if (meParent === 'catalog' || meParent === 'store') { return; }
            const hasUserData = dataJSON && typeof dataJSON === 'object'
              && ('name' in dataJSON || 'droplets' in dataJSON || 'pixelsPainted' in dataJSON);
            if (!hasUserData && !(dataJSON?.['status'] && dataJSON['status'].toString()[0] != '2')) { return; }
          }

          // If the game can not retrieve the userdata...
          if (dataJSON['status'] && dataJSON['status']?.toString()[0] != '2') {
            // The server is probably down (NOT a 2xx status)
            
            overlay.handleDisplayError(`You are not logged in!\nCould not fetch userdata.`);
            return; // Kills itself before attempting to display null userdata
          }

          const nextLevelPixels = Math.ceil(Math.pow(Math.floor(dataJSON['level']) * Math.pow(30, 0.65), (1/0.65)) - dataJSON['pixelsPainted']); // Calculates pixels to the next level

          debugLog(dataJSON['id']);
          if (!!dataJSON['id'] || dataJSON['id'] === 0) {
            debugLog(numberToEncoded(
              dataJSON['id'],
              '!#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~'
            ));
          }
          this.templateManager.userID = dataJSON['id'];
          this.extraColorsBitmap = dataJSON['extraColorsBitmap'] ?? null; // unlocked premium colors (bit 0 = color 32)
          pixelTracker.myUserId = dataJSON['id']; // used to recognise our own pixels via pixel info lookup
          
          // Store paint/cooldown information for external access
          this.userPaintData = {
            charges: dataJSON['charges'] || 0,
            maxCharges: dataJSON['maxCharges'] || 1,
            nextChargeTime: dataJSON['nextChargeTime'] || null,
            cooldownMs: dataJSON['cooldownMs'] || null,
            canPaint: dataJSON['canPaint'] || false,
            timeUntilNextCharge: null
          };
          
          // Calculate time until next charge if available
          if (this.userPaintData.nextChargeTime) {
            const nextChargeTimestamp = new Date(this.userPaintData.nextChargeTime).getTime();
            const currentTime = Date.now();
            this.userPaintData.timeUntilNextCharge = Math.max(0, nextChargeTimestamp - currentTime);
          }
          
          // Log paint data for debugging
          debugLog('Steve Marble: Paint Data:', this.userPaintData);
          
          this.droplets = dataJSON['droplets'];
          this.updateDropletsDisplay(overlay); // Updates the text content of the droplets field
          try {
            const show = JSON.parse(localStorage.getItem('bmShowDroplets') ?? 'true');
            const el = document.getElementById('bm-user-droplets');
            if (el) el.style.display = show ? '' : 'none';
          } catch(_) {}
          
          overlay.updateInnerHTML('bm-user-nextlevel-content', `Next level in <b>${new Intl.NumberFormat().format(nextLevelPixels)}</b> pixel${nextLevelPixels == 1 ? '' : 's'}`); // Updates the text content of the next level field
          try {
            const show = JSON.parse(localStorage.getItem('bmShowNextLevel') ?? 'true');
            const el = document.getElementById('bm-user-nextlevel');
            if (el) el.style.display = show ? '' : 'none';
          } catch(_) {}
          
          // Update full charge countdown
          this.updateFullChargeInfo(overlay, dataJSON);
          break;

        case 'pixel': // Request to retrieve pixel data
          const coordsTile = data['endpoint'].split('?')[0].split('/').filter(s => s && !isNaN(Number(s))); // Retrieves the tile coords as [x, y]
          const payloadExtractor = new URLSearchParams(data['endpoint'].split('?')[1]); // Declares a new payload deconstructor and passes in the fetch request payload
          const coordsPixel = [payloadExtractor.get('x'), payloadExtractor.get('y')]; // Retrieves the deconstructed pixel coords from the payload
          
          // Don't save the coords if there are previous coords that could be used
          if (this.coordsTilePixel.length && (!coordsTile.length || !coordsPixel.length)) {
            overlay.handleDisplayError(`Coordinates are malformed!\nDid you try clicking the canvas first?`);
            return; // Kills itself
          }
          
          this.coordsTilePixel = [...coordsTile, ...coordsPixel]; // Combines the two arrays such that [x, y, x, y]
          try { this.templateManager.lastClickedPixel = this.coordsTilePixel.map(Number); } catch (_) {} // Steve Tools: pixel diagnosis
          const displayTP = serverTPtoDisplayTP(coordsTile, coordsPixel);
          
          const spanElements = document.querySelectorAll('span'); // Retrieves all span elements

          // For every span element, find the one we want (pixel numbers when canvas clicked)
          for (const element of spanElements) {
            if (element.textContent.trim().includes(`${displayTP[0]}, ${displayTP[1]}`)) {

              let displayCoords = document.querySelector('#bm-display-coords'); // Find the additional pixel coords span

              const text = `(Tl X: ${coordsTile[0]}, Tl Y: ${coordsTile[1]}, Px X: ${coordsPixel[0]}, Px Y: ${coordsPixel[1]})`;
              
              // If we could not find the addition coord span, we make it then update the textContent with the new coords
              if (!displayCoords) {
                displayCoords = document.createElement('span');
                displayCoords.id = 'bm-display-coords';
                displayCoords.textContent = text;
                displayCoords.style = 'margin-left: calc(var(--spacing)*3); font-size: small;';
                element.parentNode.parentNode.parentNode.insertAdjacentElement('afterend', displayCoords);
              } else {
                displayCoords.textContent = text;
              }
            }
          }
          break;
        
        case 'tiles':

          // Runs only if the tile has the template
          let tileCoordsTile = data['endpoint'].split('/');
          tileCoordsTile = [parseInt(tileCoordsTile[tileCoordsTile.length - 2]), parseInt(tileCoordsTile[tileCoordsTile.length - 1].replace('.png', ''))];

          // Season number from the tile URL, e.g. https://wplace.live/api/files/s0/tiles
          try {
            const endpointFull = data['endpoint'] || '';
            const parts = endpointFull.split('?')[0].split('/');
            const idx = parts.lastIndexOf('tiles');
            if (idx > 0) {
              const base = parts.slice(0, idx + 1).join('/');
              const seasonMatch = base.match(/\/s(\d+)\/tiles$/);
              if (seasonMatch) pixelTracker.season = Number(seasonMatch[1]);
            }
          } catch (_) {}
          
          const blobUUID = data['blobID'];
          const blobData = data['blobData'];

          // Color picker request: real tile with the template colors on top (native size)
          if (data['picker']) {
            const tm = this.templateManager;
            let answer = null;
            try {
              if (blobData === 'cached') {
                // Fast path: tile the map loaded during the last 60 s (no network request)
                const key = `${tileCoordsTile[0]},${tileCoordsTile[1]}`;
                const recent = tm.recentRealTiles?.get(key);
                if (recent && Date.now() - recent.time < 60000 && tm.getPickerPreferTemplate()) {
                  answer = (await tm.buildPickerTile(recent.blob, tileCoordsTile)) || recent.blob;
                }
              } else {
                answer = (await tm.buildPickerTile(blobData, tileCoordsTile)) || blobData;
              }
            } catch (e) { console.warn('Steve Marble: picker tile failed', e); }
            window.postMessage({ source: 'blue-marble', blobID: blobUUID, blobData: answer || 'miss' });
            break;
          }
          
          this.templateManager.rememberRealTile(tileCoordsTile, blobData);
          const templateBlob = await this.templateManager.drawTemplateOnTile(blobData, tileCoordsTile);

          // Same Blob object (cache hit) = same picture = same id: lets the map skip the GPU upload
          let tileId = tileBlobIds.get(templateBlob);
          if (tileId == null && templateBlob && typeof templateBlob === 'object') {
            tileId = ++tileBlobIdCounter;
            tileBlobIds.set(templateBlob, tileId);
          }

          window.postMessage({
            source: 'blue-marble',
            blobID: blobUUID,
            blobData: templateBlob,
            blink: data['blink'],
            'bmTileId': tileId ?? null
          });
          break;

        case 'robots': // Request to retrieve what script types are allowed
          this.disableAll = dataJSON['userscript']?.toString().toLowerCase() == 'false'; // Disables Blue Marble if site owner wants userscripts disabled
          break;
      }
    });
  }

  /** Update full charge information from API data
   * @param {Overlay} overlay - The Overlay class instance
   * @param {Object} dataJSON - JSON data from API response
   * @since 1.0.0
   */
  updateFullChargeInfo(overlay, dataJSON) {
    // Calculate and display full charge countdown
    if (dataJSON['charges']) {
      const charges = dataJSON['charges'];
      const currentCharges = charges['count'] || 0;
      const maxCharges = charges['max'] || 1;
      const cooldownMs = charges['cooldownMs'] || 30000; // Default 30 seconds
      
      // Calculate charges needed and time to full
      const chargesNeeded = maxCharges - currentCharges;
      const timeToFullMs = chargesNeeded * cooldownMs;
      
      // Store data for countdown
      window.skirkChargeData = {
        current: currentCharges,
        max: maxCharges,
        cooldownMs: cooldownMs,
        timeToFull: timeToFullMs,
        startTime: Date.now()
      };
      
      // Initial display
      this.updateFullChargeDisplay(overlay);
      
      // Start countdown interval
      if (window.skirkChargeInterval) {
        clearInterval(window.skirkChargeInterval);
      }
      
      window.skirkChargeInterval = setInterval(() => {
        this.updateFullChargeDisplay(overlay);
      }, 1000); // Update every second
    } else {
      // No charge data available
      overlay.updateInnerHTML('bm-user-fullcharge-content','Full Charge in <b style="color: #6b7280;">N/A</b>');
      // Apply visibility setting
      try {
        const show = JSON.parse(localStorage.getItem('bmShowFullCharge') ?? 'true');
        const el = document.getElementById('bm-user-fullcharge');
        if (el) el.style.display = show ? '' : 'none';
      } catch(_) {}
    }
  }

  /** Update the droplets line: droplets → what they buy in the store (whole packs only), with a switch for paint / max. charges
   * @param {Overlay} overlay - The Overlay class instance
   * @since 1.13.0
   */
  updateDropletsDisplay(overlay) {
    const format = new Intl.NumberFormat();
    const text = `<b>Droplets:</b> ${format.format(this.droplets)}`;
    if (!Number.isFinite(this.droplets)) {
      overlay.updateInnerHTML('bm-user-droplets-content', text);
      return;
    }

    const asMax = this.dropletsAsMaxCharges;
    const packs = Math.floor(this.droplets / DROPLETS_PER_PACK);
    const amount = format.format(packs * (asMax ? MAX_CHARGES_PER_PACK : PAINT_CHARGES_PER_PACK));
    const title = asMax ? 'All droplets spent on Max. Charges' : 'All droplets spent on Paint Charges';
    const switchTitle = asMax ? 'Show Paint Charges' : 'Show Max. Charges';

    overlay.updateInnerHTML('bm-user-droplets-content',
      `${text} <span style="color: #94a3b8; font-size: 0.8em; white-space: nowrap;"><span title="${title}">→ ${amount} ${asMax ? 'max. charges' : 'pixels'}</span> <button type="button" title="${switchTitle}" aria-label="${switchTitle}" style="all: unset; cursor: pointer; padding: 2px; vertical-align: -3px; line-height: 0;">${switchIcon}</button></span>`
    );

    const button = document.querySelector('#bm-user-droplets-content button');
    if (button) button.onclick = () => {
      this.dropletsAsMaxCharges = !this.dropletsAsMaxCharges;
      this.updateDropletsDisplay(overlay);
    };
  }

  /** Update the full charge countdown display
   * @param {Overlay} overlay - The Overlay class instance
   * @since 1.0.0
   */
  updateFullChargeDisplay(overlay) {
    if (!window.skirkChargeData) return;
    
    const data = window.skirkChargeData;
    const elapsed = Date.now() - data.startTime;
    const remainingMs = Math.max(0, data.timeToFull - elapsed);
    
    // If already at full charges
    if (data.current >= data.max || remainingMs <= 0) {
      overlay.updateInnerHTML('bm-user-fullcharge-content', `Full Charge in <b style="color: #10b981;">FULL</b>`);
      
      // Apply visibility setting
      try {
        const show = JSON.parse(localStorage.getItem('bmShowFullCharge') ?? 'true');
        const el = document.getElementById('bm-user-fullcharge');
        if (el) el.style.display = show ? '' : 'none';
      } catch(_) {}
      
      // Clear interval when full
      if (window.skirkChargeInterval) {
        clearInterval(window.skirkChargeInterval);
        window.skirkChargeInterval = null;
      }
      return;
    }
    
    // Convert to days, hours, minutes, seconds (days only from 24h on)
    const totalSeconds = Math.ceil(remainingMs / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    
    let timeText = '';
    if (days > 0) {
      timeText = `${days}d ${hours}h ${minutes}m ${seconds}s`;
    } else if (hours > 0) {
      timeText = `${hours}h ${minutes}m ${seconds}s`;
    } else if (minutes > 0) {
      timeText = `${minutes}m ${seconds}s`;
    } else {
      timeText = `${seconds}s`;
    }
    
    // Calculate current charges (increases over time)
    const chargesGained = Math.floor(elapsed / data.cooldownMs);
    const currentCharges = Math.min(data.current + chargesGained, data.max);
    const chargesText = `${Math.floor(currentCharges)}/${data.max}`;
    
    // Absolute date/time of the full charge, e.g. "Fr. 18.12.2026 09:17 Uhr"
    const fullAt = new Date(data.startTime + data.timeToFull);
    const dateText = formatGermanDateTime(fullAt);

    overlay.updateInnerHTML('bm-user-fullcharge-content', 
      `Full Charge in <b style="color: #f59e0b;">${timeText}</b><br><span style="color: #94a3b8; font-size: 0.8em;">📅 ${dateText}</span> <span style="color: #6b7280; font-size: 0.8em; white-space: nowrap;">(${chargesText})</span>`
    );
    
    // Apply visibility setting
    try {
      const show = JSON.parse(localStorage.getItem('bmShowFullCharge') ?? 'true');
      const el = document.getElementById('bm-user-fullcharge');
      if (el) el.style.display = show ? '' : 'none';
    } catch(_) {}
  }
}