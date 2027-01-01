/** @file Turns any picture into wplace palette colors (built-in replacement for the external color converter).
 * Pure functions, no DOM: used by the template editor (templateEditor.js).
 * @since 1.4.0 (Steve Marble)
 */

import { colorpalette } from './utils.js';

const DEFACE = 222 | (250 << 8) | (206 << 16); // #deface = "erase" marker of Blue Marble templates, kept as it is
const ALPHA_MIN = 128; // less opaque pixels become transparent
const SLICE_MS = 20; // give the page some air after this much work

/** Palette indexes for a palette mode. 0 is transparent, 1-31 are free, 32-63 have to be unlocked.
 * @param {'all'|'free'|'unlocked'} mode
 * @param {number|null} extraColorsBitmap - wplace's bitmap of unlocked colors (bit 0 = color 32)
 * @returns {number[]}
 */
export function getPaletteIndexes(mode, extraColorsBitmap = null) {
  const out = [];
  for (let i = 1; i < colorpalette.length; i++) {
    if (i >= 32 && mode === 'free') continue;
    if (i >= 32 && mode === 'unlocked' && !((extraColorsBitmap ?? 0) & (1 << (i - 32)))) continue;
    out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------- color distances

const LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c > 0.04045 ? ((c + 0.055) / 1.055) ** 2.4 : c / 12.92;
}
const length = (a, b) => Math.sqrt(a * a + b * b); // much faster than Math.hypot
const pow7 = (v) => { const v3 = v * v * v; return v3 * v3 * v; };
const labCurve = (t) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;

/** sRGB (0-255) -> CIE L*a*b* (D65) */
export function rgbToLab(r, g, b) {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const x = labCurve((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047);
  const y = labCurve(R * 0.2126 + G * 0.7152 + B * 0.0722);
  const z = labCurve((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** Squared CIE94 distance (graphic arts weights) */
function cie94(p, q) {
  const dL = p[0] - q[0], da = p[1] - q[1], db = p[2] - q[2];
  const c1 = length(p[1], p[2]);
  const dC = c1 - length(q[1], q[2]);
  const dH2 = Math.max(0, da * da + db * db - dC * dC);
  const sC = 1 + 0.045 * c1, sH = 1 + 0.015 * c1;
  return dL * dL + (dC / sC) ** 2 + dH2 / (sH * sH);
}

/** CIEDE2000 distance (Sharma, Wu, Dalal 2005) */
export function ciede2000(p, q) {
  const rad = Math.PI / 180;
  const cBar7 = pow7((length(p[1], p[2]) + length(q[1], q[2])) / 2);
  const g = 1.5 - 0.5 * Math.sqrt(cBar7 / (cBar7 + 6103515625));
  const a1 = p[1] * g, a2 = q[1] * g;
  const c1 = length(a1, p[2]), c2 = length(a2, q[2]);
  const hue = (b, a) => { const h = Math.atan2(b, a) / rad; return h < 0 ? h + 360 : h; };
  const h1 = c1 ? hue(p[2], a1) : 0, h2 = c2 ? hue(q[2], a2) : 0;
  let dh = 0, hm = h1 + h2;
  if (c1 * c2 !== 0) {
    dh = h2 - h1;
    if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
    if (Math.abs(h1 - h2) > 180) hm += hm < 360 ? 360 : -360;
    hm /= 2;
  }
  const dL = q[0] - p[0], dC = c2 - c1;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin(dh / 2 * rad);
  const lm = (p[0] + q[0]) / 2, cm = (c1 + c2) / 2;
  const t = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad)
    + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const l50 = (lm - 50) ** 2;
  const sL = 1 + 0.015 * l50 / Math.sqrt(20 + l50), sC = 1 + 0.045 * cm, sH = 1 + 0.015 * cm * t;
  const cm7 = pow7(cm);
  const rT = -2 * Math.sqrt(cm7 / (cm7 + 6103515625)) * Math.sin(60 * Math.exp(-(((hm - 275) / 25) ** 2)) * rad);
  return Math.sqrt(Math.max(0, (dL / sL) ** 2 + (dC / sC) ** 2 + (dH / sH) ** 2 + rT * (dC / sC) * (dH / sH)));
}

/** Weighted RGB distance ("redmean") */
function weightedRgb(p, q) {
  const mean = (p[0] + q[0]) / 2;
  const dr = p[0] - q[0], dg = p[1] - q[1], db = p[2] - q[2];
  return (2 + mean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - mean) / 256) * db * db;
}

/** Creates a function (r, g, b) -> palette index of the closest color. Remembers every color it has seen.
 * @param {number[]} indexes - allowed palette indexes
 * @param {'lab'|'ciede2000'|'compuphase'} metric
 */
export function createMatcher(indexes, metric = 'lab') {
  const inRgb = metric === 'compuphase';
  const distance = inRgb ? weightedRgb : metric === 'ciede2000' ? ciede2000 : cie94;
  const convert = inRgb ? (r, g, b) => [r, g, b] : rgbToLab;
  const colors = indexes.map(i => ({ index: i, value: convert(...colorpalette[i].rgb) }));
  const seen = new Uint8Array(1 << 24); // 0 = not calculated yet
  for (const i of indexes) { const [r, g, b] = colorpalette[i].rgb; seen[r | (g << 8) | (b << 16)] = i; }
  const coarse = metric === 'ciede2000'; // slow formula: nearly identical colors (4 steps per channel) share one result
  return (r, g, b) => {
    const exact = seen[r | (g << 8) | (b << 16)];
    if (exact) return exact;
    if (coarse) { r = (r & 252) | 2; g = (g & 252) | 2; b = (b & 252) | 2; }
    const key = r | (g << 8) | (b << 16);
    if (seen[key]) return seen[key];
    const value = convert(r, g, b);
    let best = colors[0].index, min = Infinity;
    for (const c of colors) {
      const d = distance(value, c.value);
      if (d < min) { min = d; best = c.index; }
    }
    return (seen[key] = best);
  };
}

// ---------------------------------------------------------------- conversion

const pause = () => new Promise(resolve => setTimeout(resolve, 0));

/** Brings out edges and small details IN PLACE, so they survive the conversion to few colors (unsharp mask, 3x3).
 * @param {Uint8ClampedArray} data - RGBA
 * @param {number} width
 * @param {number} height
 * @param {number} amount - 0 = nothing, 1 = clearly visible
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<boolean>} false = cancelled
 * @since 1.5.0
 */
export async function enhanceDetails(data, width, height, amount, isCancelled = () => false) {
  if (!(amount > 0)) return true;
  const source = data.slice();
  let sliceStart = Date.now();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (source[i + 3] < ALPHA_MIN || (source[i] | (source[i + 1] << 8) | (source[i + 2] << 16)) === DEFACE) continue;
      let r = 0, g = 0, b = 0, weights = 0;
      for (let dy = -1; dy <= 1; dy++) {
        if (y + dy < 0 || y + dy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width) continue;
          const j = i + (dy * width + dx) * 4;
          if (source[j + 3] < ALPHA_MIN) continue; // the invisible color of transparent pixels must not leak in
          const weight = (dx ? 1 : 2) * (dy ? 1 : 2);
          r += source[j] * weight; g += source[j + 1] * weight; b += source[j + 2] * weight;
          weights += weight;
        }
      }
      data[i] = source[i] + amount * (source[i] - r / weights); // the array clamps to 0-255
      data[i + 1] = source[i + 1] + amount * (source[i + 1] - g / weights);
      data[i + 2] = source[i + 2] + amount * (source[i + 2] - b / weights);
    }
    if (Date.now() - sliceStart > SLICE_MS) {
      await pause();
      if (isCancelled()) return false;
      sliceStart = Date.now();
    }
  }
  return true;
}

/** Converts RGBA pixels to palette colors IN PLACE.
 * @param {Uint8ClampedArray} data - RGBA
 * @param {number} width
 * @param {number} height
 * @param {(r: number, g: number, b: number) => number} match - see {@link createMatcher}
 * @param {boolean} dithering - Floyd-Steinberg error diffusion
 * @param {() => boolean} [isCancelled]
 * @returns {Promise<{pixels: number, colors: Map<number, number>}|null>} null = cancelled
 */
export async function convertToPalette(data, width, height, match, dithering, isCancelled = () => false) {
  const counts = new Uint32Array(colorpalette.length);
  let pixels = 0;
  // Error of this row and the next one, one spare pixel at both ends
  let errors = new Float32Array((width + 2) * 3), nextErrors = new Float32Array((width + 2) * 3);
  let sliceStart = Date.now();

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < ALPHA_MIN) { data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0; continue; }
      data[i + 3] = 255;
      pixels++;
      let r = data[i], g = data[i + 1], b = data[i + 2];
      if ((r | (g << 8) | (b << 16)) === DEFACE) continue;
      const e = (x + 1) * 3;
      if (dithering) {
        r = Math.max(0, Math.min(255, Math.round(r + errors[e])));
        g = Math.max(0, Math.min(255, Math.round(g + errors[e + 1])));
        b = Math.max(0, Math.min(255, Math.round(b + errors[e + 2])));
      }
      const index = match(r, g, b);
      const rgb = colorpalette[index].rgb;
      counts[index]++;
      data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2];
      if (dithering) {
        for (let c = 0; c < 3; c++) {
          const error = (c === 0 ? r : c === 1 ? g : b) - rgb[c];
          errors[e + 3 + c] += error * 7 / 16;
          nextErrors[e - 3 + c] += error * 3 / 16;
          nextErrors[e + c] += error * 5 / 16;
          nextErrors[e + 3 + c] += error / 16;
        }
      }
    }
    [errors, nextErrors] = [nextErrors, errors];
    nextErrors.fill(0);
    if (Date.now() - sliceStart > SLICE_MS) {
      await pause();
      if (isCancelled()) return null;
      sliceStart = Date.now();
    }
  }
  const colors = new Map();
  counts.forEach((n, index) => { if (n) colors.set(index, n); });
  return { pixels, colors };
}

/** Looks at the source picture: is it already made of palette colors, and does it look like pixel art?
 * @param {Uint8ClampedArray} data - RGBA
 * @param {{exact: boolean, seen: Set<number>}} state - carried over between parts of a big picture
 */
export function inspectPixels(data, state) {
  const palette = inspectPixels.palette ??= new Set([DEFACE, ...colorpalette.slice(1).map(({ rgb }) => rgb[0] | (rgb[1] << 8) | (rgb[2] << 16))]);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < ALPHA_MIN) continue;
    const key = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16);
    if (state.exact && !palette.has(key)) state.exact = false;
    if (state.seen.size <= 128) state.seen.add(key);
    if (!state.exact && state.seen.size > 128) return;
  }
}
