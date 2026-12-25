import { execFileSync } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const sidecarEntry = path.join(rootDir, 'src', 'server', 'sidecar.ts');
const sidecarDistDir = path.join(rootDir, 'dist', 'sidecar');
const bundlePath = path.join(sidecarDistDir, 'sidecar.cjs');
const seaConfigPath = path.join(sidecarDistDir, 'sea-config.json');
const binariesDir = path.join(rootDir, 'src-tauri', 'binaries');
const seaOutputPath = path.join(
  binariesDir,
  'freedish-sidecar-x86_64-pc-windows-msvc.exe',
);

fs.mkdirSync(sidecarDistDir, { recursive: true });
fs.mkdirSync(binariesDir, { recursive: true });

await build({
  entryPoints: [sidecarEntry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: bundlePath,
  define: {
    'import.meta.url': '__import_meta_url__',
  },
  banner: {
    js: "const __import_meta_url__ = require('node:url').pathToFileURL(__filename).href;",
  },
});

const seaConfig = {
  main: bundlePath,
  output: seaOutputPath,
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
};

fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

execFileSync(process.execPath, ['--build-sea', seaConfigPath], {
  cwd: rootDir,
  stdio: 'inherit',
});

console.log(`Built sidecar SEA binary: ${seaOutputPath}`);
