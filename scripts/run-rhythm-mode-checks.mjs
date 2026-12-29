/**
 * 用 esbuild 把校验脚本及其 TS 依赖打成临时 ESM 再执行。
 * 与 run-progression-checks.mjs 同构，避免引入运行时 loader。
 */
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const entry = fileURLToPath(new URL('./validate-rhythm-modes.mjs', import.meta.url));
const tempDir = await mkdtemp(path.join(tmpdir(), 'chordflow-rhythm-modes-'));
const outfile = path.join(tempDir, 'validate-rhythm-modes.bundle.mjs');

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
