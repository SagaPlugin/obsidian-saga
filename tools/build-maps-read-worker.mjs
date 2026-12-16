import { build } from 'esbuild';
import { resolve } from 'node:path';

/** Build the exact production validator and summary code, without runtime imports or another shipped asset. */
export async function buildMapsReadWorker() {
  const result = await build({ entryPoints: ['src/maps/workers/maps-read-worker-entry.ts'], bundle: true, write: false,
    format: 'iife', platform: 'browser', target: 'es2022', minify: true, metafile: true,
    // Shared settlement registries use window as their global namespace; no DOM is used by the reader.
    banner: { js: 'var window = globalThis;' } });
  if (Object.values(result.metafile.outputs).some(output => output.imports.length)) throw new Error('Maps read worker must be self-contained.');
  return { code: result.outputFiles[0].text, files: Object.keys(result.metafile.inputs).map(file => resolve(file)) };
}
