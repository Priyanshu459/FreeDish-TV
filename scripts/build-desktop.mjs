import { execFileSync } from 'node:child_process';
import console from 'node:console';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const args = new Set(process.argv.slice(2));
const onlyInstaller = args.has('--installer') && !args.has('--portable');
const onlyPortable = args.has('--portable') && !args.has('--installer');
const buildInstaller = !onlyPortable;
const buildPortable = !onlyInstaller;

const tauriConfig = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'src-tauri', 'tauri.conf.json'), 'utf8'),
);
const productName = tauriConfig.productName ?? 'FreeDish TV';
const version = tauriConfig.version ?? '1.0.0';

const tauriCliPath = path.join(
  rootDir,
  'node_modules',
  '@tauri-apps',
  'cli',
  'tauri.js',
);
const sidecarScriptPath = path.join(rootDir, 'scripts', 'build-sidecar.mjs');
const releaseDir = path.join(rootDir, 'src-tauri', 'target', 'release');
const nsisInstallerPath = path.join(
  releaseDir,
  'bundle',
  'nsis',
  `${productName}_${version}_x64-setup.exe`,
);
const portableDir = path.join(releaseDir, 'bundle', 'portable');
const portableExePath = path.join(
  portableDir,
  `${productName}_${version}_x64-portable.exe`,
);

function runNpmBuild() {
  const npmExecPath = process.env.npm_execpath;
  if (npmExecPath && npmExecPath.endsWith('.js') && fs.existsSync(npmExecPath)) {
    execFileSync(process.execPath, [npmExecPath, 'run', 'build'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    return;
  }

  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run build'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync('npm', ['run', 'build'], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  }
}

function runNodeScript(scriptPath, scriptArgs = []) {
  execFileSync(process.execPath, [scriptPath, ...scriptArgs], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}

console.log('1/4 Building server and client assets...');
runNpmBuild();

console.log('2/4 Building standalone Node SEA sidecar...');
runNodeScript(sidecarScriptPath);

if (buildInstaller) {
  console.log('3/4 Building Windows NSIS installer...');
  runNodeScript(tauriCliPath, ['build']);
  if (!fs.existsSync(nsisInstallerPath)) {
    throw new Error(`Expected NSIS installer not found at ${nsisInstallerPath}`);
  }
  const size = fs.statSync(nsisInstallerPath).size;
  console.log(`Built NSIS installer: ${nsisInstallerPath} (${size} bytes)`);
}

if (buildPortable) {
  console.log('4/4 Building standalone portable executable...');
  runNodeScript(tauriCliPath, [
    'build',
    '--no-bundle',
    '--features',
    'embedded-sidecar',
  ]);
  const builtExePath = path.join(releaseDir, 'freedish-tv.exe');
  if (!fs.existsSync(builtExePath)) {
    throw new Error(`Expected release executable not found at ${builtExePath}`);
  }
  fs.mkdirSync(portableDir, { recursive: true });
  fs.copyFileSync(builtExePath, portableExePath);
  const size = fs.statSync(portableExePath).size;
  console.log(`Built portable executable: ${portableExePath} (${size} bytes)`);
}
