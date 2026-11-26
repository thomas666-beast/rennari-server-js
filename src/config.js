import { statSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validTokenFormat } from './auth.js';

export const CONFIG_DEFAULTS = Object.freeze({
  HOST: '127.0.0.1',
  PORT: 3000,
  PATH: '/ws',
  SERIALIZER: 'msgpack',
  RECOVERY: false,
});

export class RennariConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RennariConfigError';
  }
}

function bad(message) {
  throw new RennariConfigError(message);
}

// Fills in defaults and checks every setting. Unknown keys are kept, so your
// own settings can live in the same file.
export function validateConfig(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    bad('the config file must export an object: export default { ... }');
  }
  const c = { ...CONFIG_DEFAULTS, ALLOWED_ORIGINS: [], ...raw };

  if (!validTokenFormat(c.TOKEN_APP)) {
    bad('TOKEN_APP must be 32-256 characters from A-Za-z0-9._~- and must not be CHANGE_ME');
  }
  if (c.SERIALIZER !== 'msgpack' && c.SERIALIZER !== 'json') bad("SERIALIZER must be 'msgpack' or 'json'");
  if (!Number.isInteger(c.PORT) || c.PORT < 0 || c.PORT > 65535) bad('PORT must be an integer from 0 to 65535');
  if (typeof c.HOST !== 'string' || c.HOST === '') bad('HOST must be a non-empty string');
  if (typeof c.PATH !== 'string' || !c.PATH.startsWith('/')) bad("PATH must be a string starting with '/'");
  if (typeof c.RECOVERY !== 'boolean') bad('RECOVERY must be true or false');
  if (!Array.isArray(c.ALLOWED_ORIGINS) || !c.ALLOWED_ORIGINS.every((o) => typeof o === 'string')) {
    bad('ALLOWED_ORIGINS must be an array of origin strings');
  }
  return c;
}

function defaultConfigPath() {
  let dir = process.cwd();
  try {
    if (process.argv[1]) dir = dirname(realpathSync(process.argv[1]));
  } catch (_e) { /* fall back to the working directory */ }
  return join(dir, 'config.js');
}

function toPath(file) {
  if (file === undefined) return defaultConfigPath();
  if (file instanceof URL) return fileURLToPath(file);
  return resolve(file);
}

async function readConfig(file) {
  const path = toPath(file);
  const name = basename(path);

  let stat;
  try {
    stat = statSync(path);
  } catch (_e) {
    bad(`${name} not found (looked in ${dirname(path)}). Copy config.example.js to ${name}, set TOKEN_APP, then run: chmod 600 ${name}`);
  }
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) {
    bad(`${name} must be private because it holds your app token. Run: chmod 600 ${name}`);
  }

  let mod;
  try {
    mod = await import(pathToFileURL(path).href);
  } catch (e) {
    bad(`cannot load ${name}: ${e.message}`);
  }
  return validateConfig(mod.default);
}

// Loads and validates the private config file. With no argument it reads
// config.js from the folder of the script you started with `node`.
// A bad config prints one clear line and exits with status 1; pass
// { throwOnError: true } to get a RennariConfigError instead (tests, tools).
export async function loadConfig(file, { throwOnError = false } = {}) {
  try {
    return await readConfig(file);
  } catch (e) {
    if (throwOnError || !(e instanceof RennariConfigError)) throw e;
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}
