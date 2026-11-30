'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
const envPath = path.join(root, '.env');
const storeEnvPath = path.join(root, 'store.env');
const { parsed, error } = dotenv.config({ path: envPath });

if (error) {
  throw new Error(`Impossible de charger ${envPath}: ${error.message}`);
}

const requiredKeys = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'];
const config = requiredKeys.map((key) => {
  const value = parsed?.[key];
  if (!value || /[\r\n]/.test(value)) {
    throw new Error(`${key} doit être configuré dans .env.`);
  }
  return `${key}=${value}`;
});

if (fs.existsSync(storeEnvPath)) {
  throw new Error('store.env existe déjà. Déplace-le avant de lancer la compilation.');
}

function run(label, script, args) {
  console.log(`\n▶ ${label}`);
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} a échoué (code ${result.status}).`);
  }
}

let createdStoreEnv = false;
try {
  fs.writeFileSync(storeEnvPath, `${config.join('\n')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx'
  });
  createdStoreEnv = true;

  run('Compilation de l’interface', path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), ['build']);

  const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
  for (const arch of ['x64']) {
    run(
      `Création de l’installateur Windows ${arch}`,
      builder,
      [
        '--win', 'nsis', `--${arch}`, '--publish', 'never',
        `--config.directories.output=release-windows8-${arch}`
      ]
    );
  }
} finally {
  if (createdStoreEnv) fs.rmSync(storeEnvPath, { force: true });
}
