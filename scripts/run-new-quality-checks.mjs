/**
 * 用 esbuild 把 check-new-qualities.mjs 及其 TS 依赖打成临时 ESM 文件再执行。
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const entry = fileURLToPath(new URL('./check-new-qualities.mjs', import.meta.url));
const tempDir = await mkdtemp(path.join(tmpdir(), 'chordflow-newq-'));
const outfile = path.join(tempDir, 'check-new-qualities.bundle.mjs');

try {
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent',
  });
  await import(pathToFileURL(outfile).href);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
