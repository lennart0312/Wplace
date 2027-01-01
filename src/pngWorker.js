/** @file Encodes finished tiles as PNG in a background thread.
 * canvas.toBlob() works in small steps whenever the browser is idle. While the map moves it almost never is,
 * so a tile could wait for more than a second, and the steps themselves cost frames.
 * Without a worker (blocked or not supported) the tiles are encoded the old way.
 * @since 1.11.0 (Steve Marble)
 */

// Runs in the worker. Plain text, because the build mangles property names.
const WORKER_SOURCE = `
let canvas = null, context = null;
onmessage = async (event) => {
  const { id, bitmap } = event.data;
  try {
    if (!canvas || canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      context = canvas.getContext('2d', { willReadFrequently: true });
      context.globalCompositeOperation = 'copy';
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    postMessage({ id, blob: await canvas.convertToBlob({ type: 'image/png' }) });
  } catch (error) {
    postMessage({ id, error: String(error) });
  }
};`;

const TIMEOUT = 10000; // without any answer for this long the worker counts as stuck

let worker = null;
let ready = false;
let lastId = 0;
let watchdog = null;
const jobs = new Map(); // id -> {resolve, reject}

function watch() {
  clearTimeout(watchdog);
  watchdog = jobs.size ? setTimeout(() => stop('PNG worker timeout'), TIMEOUT) : null;
}

function stop(reason) {
  ready = false;
  clearTimeout(watchdog);
  worker?.terminate();
  worker = null;
  for (const job of jobs.values()) job.reject(new Error(reason));
  jobs.clear();
}

function send(bitmap) {
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    jobs.set(id, { resolve, reject });
    if (jobs.size === 1) watch();
    worker.postMessage({ 'id': id, 'bitmap': bitmap }, [bitmap]);
  });
}

/** Starts the worker. It is used only after it has encoded a first test picture. */
async function start() {
  try {
    if (typeof OffscreenCanvas === 'undefined' || !OffscreenCanvas.prototype.transferToImageBitmap) return;
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    worker = new Worker(url);
    worker.onerror = () => stop('PNG worker failed');
    worker.onmessage = (event) => {
      URL.revokeObjectURL(url);
      const data = event.data;
      const job = jobs.get(data['id']);
      if (!job) return;
      jobs.delete(data['id']);
      watch();
      if (data['blob'] instanceof Blob) job.resolve(data['blob']);
      else job.reject(new Error(data['error']));
    };
    const test = new OffscreenCanvas(1, 1);
    test.getContext('2d');
    await send(test.transferToImageBitmap());
    ready = true;
  } catch (_) {
    stop('PNG worker not available');
  }
}
start();

export const isPngWorkerReady = () => ready;

/** Encodes the canvas in the worker. The canvas is empty afterwards.
 * @param {OffscreenCanvas} canvas
 * @returns {Promise<Blob>} rejects if the worker fails; it is switched off then
 */
export async function encodeInWorker(canvas) {
  try {
    return await send(canvas.transferToImageBitmap());
  } catch (error) {
    stop('PNG worker failed');
    throw error;
  }
}
