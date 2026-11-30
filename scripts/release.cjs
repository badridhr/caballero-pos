/**
 * CABALLERO POS — Script de publication d'une nouvelle version
 * Usage: npm run release
 * 
 * Prérequis:
 *   - GH_TOKEN=<token avec accès aux releases> dans .env ou dans l'environnement
 *   - git initialisé et remote "origin" pointant vers GitHub
 *   - npm version patch|minor|major exécuté avant (ou modifier version dans package.json)
 */
'use strict';

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// Charger .env
const envPath = path.join(__dirname, '../.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const [key, ...rest] = line.trim().split('=');
    if (key && rest.length && !process.env[key.trim()]) process.env[key.trim()] = rest.join('=').trim();
  }
}

const pkg = require('../package.json');
const version = pkg.version;
const storeEnvPath = path.join(__dirname, '../store.env');

// Validation
if (!process.env.GH_TOKEN) {
  console.error('\n❌  GH_TOKEN non défini.');
  console.error('   Ajoutez  GH_TOKEN=<votre_token>  dans le fichier .env\n');
  process.exit(1);
}

console.log('\n╔══════════════════════════════════════════╗');
console.log(`║   CABALLERO POS  —  Publication v${version}  `);
console.log('╚══════════════════════════════════════════╝\n');

function run(cmd, label) {
  console.log(`▶  ${label}…`);
  execSync(cmd, { stdio: 'inherit', env: { ...process.env } });
  console.log(`✅  ${label} terminé.\n`);
}

try {
  const storeValues = ['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY'].map((key) => {
    const value = process.env[key];
    if (!value || /[\r\n]/.test(value)) {
      throw new Error(`${key} doit être configuré dans .env ou dans l'environnement.`);
    }
    return `${key}=${value}`;
  });
  fs.writeFileSync(storeEnvPath, `${storeValues.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });

  run('npm run build', 'Compilation Vite (interface)');
  run('npx electron-builder --publish always', 'Construction + publication vers GitHub Releases');

  console.log('╔══════════════════════════════════════════╗');
  console.log(`║  🚀  v${version} publié avec succès !`);
  console.log('║  Les clients téléchargeront la mise à jour automatiquement.');
  console.log('╚══════════════════════════════════════════╝\n');
} catch (err) {
  console.error('\n❌  Échec de la publication :', err.message);
  process.exitCode = 1;
} finally {
  if (fs.existsSync(storeEnvPath)) fs.unlinkSync(storeEnvPath);
}

