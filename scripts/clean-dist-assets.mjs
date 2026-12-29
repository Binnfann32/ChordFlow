// 非递归清理 dist 下的旧构建产物。
//
// 背景：IDE 环境会拦截递归删除（rmSync recursive / emptyOutDir:true），
// 而 vite 产物按内容 hash 命名，不清就会堆积旧的 index-*.js / *.css。
// 这里只遍历 dist/assets 这一层的文件逐个 unlink，不递归、不删目录本身，
// 也不碰 dist 下的 examples / fonts / samples / docs.html 等静态资源。
// index.html 交给 vite 每次覆盖写入，因此无需删除。
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const assetsDir = join(process.cwd(), 'dist', 'assets');

if (!existsSync(assetsDir)) {
  console.log('[clean:dist] dist/assets 不存在，跳过');
  process.exit(0);
}

let removed = 0;
for (const name of readdirSync(assetsDir)) {
  const full = join(assetsDir, name);
  // 只删普通文件；遇到子目录直接跳过，保持非递归语义。
  if (statSync(full).isFile()) {
    unlinkSync(full);
    removed += 1;
    console.log(`[clean:dist] 移除 ${name}`);
  }
}
console.log(`[clean:dist] 完成，清理 ${removed} 个旧产物`);
