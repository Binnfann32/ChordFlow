/**
 * 用 esbuild 把 check-free-detect.mjs 及其 TS 依赖（freeDetect.ts / chordDetect.ts / i18n）
 * 打成临时 ESM 文件再执行，跑完清理临时目录。
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const entry = fileURLToPath(new URL('./check-free-detect.mjs', import.meta.url));
const tempDir = await mkdtemp(path.join(tmpdir(), 'chordflow-free-detect-'));
const outfile = path.join(tempDir, 'check-free-detect.bundle.mjs');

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