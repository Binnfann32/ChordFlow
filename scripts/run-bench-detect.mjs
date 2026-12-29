/**
 * 用 esbuild 把 check-detect-perf.mjs 及其 TS 依赖打成一个临时 ESM 文件再执行，
 * 让检测内核能在 Node 侧直接做离线基准与指纹比对。
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const entry = fileURLToPath(new URL('./check-detect-perf.mjs', import.meta.url));
const tempDir = await mkdtemp(path.join(tmpdir(), 'chordflow-bench-detect-'));
const outfile = path.join(tempDir, 'check-detect-perf.bundle.mjs');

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
