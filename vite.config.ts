import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
  version: string;
};
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8')) as {
  version: string;
};
if (packageJson.version !== manifest.version) {
  throw new Error(
    `package.json version ${packageJson.version} does not match manifest.json version ${manifest.version}`,
  );
}

function sourceRevision(): string {
  const fromEnvironment = process.env.GITHUB_SHA?.trim();
  if (fromEnvironment) return fromEnvironment;
  try {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], {
      encoding: 'utf8',
    }).trim();
    return dirty ? `${revision}-dirty` : revision;
  } catch {
    return 'unknown';
  }
}

const revision = sourceRevision();
const timestamp =
  process.env.R4_BUILD_TIMESTAMP?.trim() || new Date().toISOString();
const buildInfo = {
  version: packageJson.version,
  sourceRevision: revision,
  buildTimestamp: timestamp,
  buildId: `${packageJson.version}-${revision.slice(0, 12)}-${timestamp.replace(/\D/g, '')}`,
};

const hostProvidedDependencies = [
  '@wealthfolio/addon-sdk',
  '@wealthfolio/ui',
  'react',
  'react-dom',
  'react/jsx-runtime',
];

export default defineConfig({
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __R4_BUILD_INFO__: JSON.stringify(buildInfo),
  },
  build: {
    target: ['chrome107', 'edge107', 'firefox104', 'safari16'],
    lib: {
      entry: 'src/index.tsx',
      fileName: () => 'addon.js',
      formats: ['es'],
    },
    outDir: 'dist',
    minify: true,
    sourcemap: false,
    rollupOptions: {
      external: hostProvidedDependencies,
    },
  },
  plugins: [
    react(),
    {
      name: 'r4-build-identity',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'build-info.json',
          source: `${JSON.stringify(buildInfo, null, 2)}\n`,
        });
      },
    },
  ],
});
