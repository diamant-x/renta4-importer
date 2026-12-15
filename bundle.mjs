import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';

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

if (manifest.main !== 'addon.js') {
  throw new Error('manifest.json "main" must be "addon.js"');
}
if (!existsSync('dist/addon.js')) {
  throw new Error('dist/addon.js is missing; run the build first');
}

copyFileSync('manifest.json', 'dist/manifest.json');
copyFileSync('README.md', 'dist/README.md');
rmSync('renta4-importer.zip', { force: true });

execFileSync('zip', ['-r', '../renta4-importer.zip', '.', '-x', '*.map'], {
  cwd: 'dist',
  stdio: 'inherit',
});
