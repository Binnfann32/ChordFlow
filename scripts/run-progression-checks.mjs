/**
 * 用 esbuild 把 validate-progressions.mjs 及其 TS 依赖打成一个临时 ESM 文件再执行，
 * 避免为校验脚本引入额外的运行时或 loader。
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const entry = fileURLToPath(new URL('./validate-progressions.mjs', import.meta.url));
const tempDir = await mkdtemp(path.join(tmpdir(), 'chordflow-progressions-'));
const outfile = path.join(tempDir, 'validate-progressions.bundle.mjs');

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
