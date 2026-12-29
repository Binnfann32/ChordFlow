/**
 * 采样打包：把一整套分散的 .ogg 合成「一个 pack 文件 + 一份偏移索引」。
 *
 * 为什么打包：
 *   1. Rhodes 65 个 + DX7 36 个 = 101 个文件。加载器要按音高切片、并发限流、单文件重试、
 *      单音缺层整音跳过 —— 101 次请求就有 101 个可能失败的地方；
 *   2. 打成两个 pack 之后，每个库一次请求、一次重试、一次缓存条目，加载器回到十几行；
 *   3. pack 文件名带内容哈希（rhodes-<hash>.pack），静态服务可以按 immutable 永久缓存，
 *      「dev server 重启留下半截缓存条目」这类问题从根上不存在。
 *
 * 源文件仍在仓库里（samples-src/<name>/*.ogg），只是不进 public、不进 dist。
 * 运行：npm run pack:samples
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SRC = join(ROOT, 'samples-src');
const OUT = join(ROOT, 'public', 'samples');
const LIBRARIES = ['rhodes', 'dx7'];

mkdirSync(OUT, { recursive: true });

for (const name of LIBRARIES) {
  const dir = join(SRC, name);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.ogg'))
    .sort();
  if (files.length === 0) {
    console.error(`没有找到 ${name} 的采样文件：${dir}`);
    process.exit(1);
  }
  const parts = [];
  const index = {};
  let offset = 0;
  for (const f of files) {
    const bytes = readFileSync(join(dir, f));
    index[f] = [offset, bytes.length];
    parts.push(bytes);
    offset += bytes.length;
  }
  const pack = Buffer.concat(parts);
  // 哈希取内容 + 文件清单：增删文件或换任一采样都会换名
  const hash = createHash('sha1').update(pack).update(files.join('|')).digest('hex').slice(0, 10);
  const packName = `${name}-${hash}.pack`;
  writeFileSync(join(OUT, packName), pack);
  writeFileSync(
    join(OUT, `${name}.json`),
    JSON.stringify({ name, pack: packName, size: pack.length, files: index })
  );
  console.log(`${name}: ${files.length} 个文件 → ${packName} (${(pack.length / 1048576).toFixed(2)} MB)`);

  // 清掉旧哈希的 pack（public 与 dist 各一份）：否则换采样后旧包会一直躺在目录里
  for (const dirOut of [OUT, join(ROOT, 'dist', 'samples')]) {
    if (!existsSync(dirOut)) continue;
    for (const f of readdirSync(dirOut)) {
      if (f.startsWith(`${name}-`) && f.endsWith('.pack') && f !== packName) {
        unlinkSync(join(dirOut, f));
        console.log(`  清理旧包 ${f}`);
      }
    }
  }
}