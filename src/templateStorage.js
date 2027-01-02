/** Writes the template data to the userscript storage.
 * Small data is stored in "bmTemplates". Large data is split into "bmTemplates_part_N" and
 * "bmTemplates_chunkCount" says how many parts there are. While that count is above 0 only the
 * parts are read, so it has to go back to 0 when the data gets small again. Otherwise deleted
 * templates come back after a reload and later changes are lost.
 *
 * Values are emptied instead of deleted, because the script has no grant for deleting. The new data
 * is always written completely before the reader is switched over to it.
 * @since 1.11.1
 */

const CHUNK_SIZE = 900000; // ~0.9MB per chunk

async function readCount() {
  let count = 0;
  if (typeof GM_getValue !== 'undefined') count = GM_getValue('bmTemplates_chunkCount', 0);
  else if (typeof GM !== 'undefined' && GM.getValue) count = await GM.getValue('bmTemplates_chunkCount', 0);
  return Number(count) || 0;
}

async function write(key, value) {
  if (typeof GM !== 'undefined' && GM.setValue) await GM.setValue(key, value);
  else GM_setValue(key, value);
}

/** @returns {boolean} true if the userscript storage can be written */
export function hasScriptStorage() {
  return (typeof GM !== 'undefined' && !!GM.setValue) || typeof GM_setValue !== 'undefined';
}

/**
 * @param {string} data - all templates as JSON
 * @param {number} timestamp - time of the last change
 */
export async function writeTemplateData(data, timestamp) {
  const oldCount = await readCount();
  const count = data.length > CHUNK_SIZE ? Math.ceil(data.length / CHUNK_SIZE) : 0;

  if (count) {
    for (let i = 0; i < count; i++) await write(`bmTemplates_part_${i}`, data.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
  } else {
    await write('bmTemplates', data);
  }
  if (count || oldCount) await write('bmTemplates_chunkCount', count);
  await write('bmTemplates_timestamp', timestamp);

  // The new data is active, free the space of the old one
  if (count && !oldCount) await write('bmTemplates', '');
  for (let i = count; i < oldCount; i++) await write(`bmTemplates_part_${i}`, '');
}
