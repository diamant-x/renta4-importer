import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

const rawManifest = readFileSync('manifest.json');
if (rawManifest.length >= 3 &&
    rawManifest[0] === 0xef &&
    rawManifest[1] === 0xbb &&
    rawManifest[2] === 0xbf) {
  throw new Error('manifest.json must not have a UTF-8 BOM');
}

const manifest = JSON.parse(
  new TextDecoder('utf-8', { fatal: true }).decode(rawManifest),
);
const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
const buildInfo = JSON.parse(readFileSync('dist/build-info.json', 'utf8'));

if (manifest.main !== 'addon.js') {
  throw new Error('manifest.json "main" must be "addon.js"');
}
if (manifest.version !== packageJson.version) {
  throw new Error('manifest.json and package.json versions must match');
}
if (buildInfo.version !== manifest.version) {
  throw new Error('The embedded build version must match the package version');
}
if (
  !buildInfo.buildId ||
  !buildInfo.sourceRevision ||
  buildInfo.sourceRevision === 'unknown' ||
  !buildInfo.buildTimestamp
) {
  throw new Error('The production build identity is incomplete');
}
if (!existsSync('dist/addon.js')) {
  throw new Error('dist/addon.js is missing; run the build first');
}
const addon = readFileSync('dist/addon.js', 'utf8');
for (const value of [
  buildInfo.buildId,
  buildInfo.sourceRevision,
  buildInfo.buildTimestamp,
]) {
  if (!addon.includes(value)) {
    throw new Error(`The addon bundle does not contain build identity value: ${value}`);
  }
}

writeFileSync(
  'dist/manifest.json',
  `${JSON.stringify({ ...manifest, build: buildInfo }, null, 2)}\n`,
);
copyFileSync('README.md', 'dist/README.md');
rmSync('dist/build-info.json');
rmSync('renta4-importer.zip', { force: true });

execFileSync('zip', ['-r', '../renta4-importer.zip', '.', '-x', '*.map'], {
  cwd: 'dist',
  stdio: 'inherit',
});
