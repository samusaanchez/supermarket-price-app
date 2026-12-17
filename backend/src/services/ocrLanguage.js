const { constants } = require('node:fs');
const { access, stat } = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_DIRECTORY = path.join(__dirname, '..', '..');

function unavailable() {
  const error = new Error('No están disponibles los datos de español para OCR');
  error.code = 'OCR_IDIOMA_NO_DISPONIBLE';
  return error;
}

async function resolveOcrLanguage(env = process.env) {
  const directory = env.OCR_LANG_DIR?.trim() || DEFAULT_DIRECTORY;
  if (!path.isAbsolute(directory)) throw unavailable();
  const file = path.join(directory, 'spa.traineddata');
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size === 0) throw unavailable();
    await access(file, constants.R_OK);
    return directory;
  } catch {
    // Never expose local paths or configuration when OCR is not available.
    throw unavailable();
  }
}

module.exports = { resolveOcrLanguage };
