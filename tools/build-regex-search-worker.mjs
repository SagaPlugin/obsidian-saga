import { build } from 'esbuild';
import { resolve } from 'node:path';

/** Bundle the manuscript regex search worker: the same pure search code the tests run, without runtime imports. */
export async function buildRegexSearchWorker() {
  const result = await build({ entryPoints: ['src/manuscript/replace/regex-search-worker-entry.ts'], bundle: true, write: false,
    format: 'iife', platform: 'browser', target: 'es2022', minify: true, metafile: true });
  if (Object.values(result.metafile.outputs).some(output => output.imports.length)) throw new Error('The regex search worker must be self-contained.');
  return { code: result.outputFiles[0].text, files: Object.keys(result.metafile.inputs).map(file => resolve(file)) };
}
