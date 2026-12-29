import { copyFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';

const root = process.cwd();
// 版本号唯一来源：根 package.json。构建期注入渲染层，界面「版本」行直接读取，
// 不需要再做第二份手工同步；桌面壳 package.json 由 build-renderer.js 同步。
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version: string };
const now = new Date();
const pad = (n: number) => String(n).padStart(2, '0');
// 版本行日期：YYMMDDTHH，如 261023T12 —— 紧凑到能直接跟在版本号右边
const buildTime = `${String(now.getFullYear()).slice(-2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}T${pad(now.getHours())}`;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(buildTime),
  },
  plugins: [
    {
      name: 'restart-on-package-json',
      // 版本号与构建时刻是服务启动时读进 define 的，改了 package.json 不重启，
      // 页面上的「版本」行会一直显示旧号（曾经 2.9.0 就是这么挂在界面上的）。
      // 盯住 package.json 自己重启，define 重新取值。
      configureServer(server) {
        const pkgPath = resolve(root, 'package.json');
        server.watcher.add(pkgPath);
        server.watcher.on('change', (file) => {
          if (resolve(file) === pkgPath) server.restart();
        });
      },
    },
    {
      name: 'copy-docs',
      // docs.html 是独立静态页，不参与模块图；构建后复制到 dist，
      // 让网页版与桌面壳内的「玩法说明」链接都能直接打开。
      closeBundle() {
        copyFileSync(resolve(root, 'docs.html'), resolve(root, 'dist/docs.html'));
      },
    },
    {
      name: 'precompress-dist',
      // 构建期用 Node 的 zlib 把文本资源预压成 .br / .gz 侧车：
      // 运行时服务（server/serve.mjs）直接读侧车发出去，不在请求线程里同步压缩；
      // brotli 11 档压主脚本比 gzip 小约 1/4，又不占运行时 CPU。
      apply: 'build',
      closeBundle() {
        const dist = resolve(root, 'dist');
        copyFileSync(resolve(root, 'docs.html'), join(dist, 'docs.html'));
        const TEXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.md']);
        let rawTotal = 0;
        let brTotal = 0;
        let count = 0;
        const walk = (dir: string) => {
          for (const name of readdirSync(dir)) {
            const full = join(dir, name);
            const st = statSync(full);
            if (st.isDirectory()) {
              walk(full);
              continue;
            }
            const dot = name.lastIndexOf('.');
            if (dot < 0 || !TEXT.has(name.slice(dot))) continue;
            if (st.size <= 1024 || st.size >= 8 * 1024 * 1024) continue;
            const src = readFileSync(full);
            const br = brotliCompressSync(src, {
              params: {
                [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
                [zlibConstants.BROTLI_PARAM_SIZE_HINT]: src.length,
              },
            });
            if (br.length < src.length * 0.92) writeFileSync(`${full}.br`, br);
            const gz = gzipSync(src, { level: 9 });
            if (gz.length < src.length * 0.92) writeFileSync(`${full}.gz`, gz);
            rawTotal += src.length;
            brTotal += br.length;
            count += 1;
          }
        };
        walk(dist);
        console.log(`[precompress] ${count} 个文本资源：${(rawTotal / 1024).toFixed(0)}KB → br ${(brTotal / 1024).toFixed(0)}KB`);
      },
    },
  ],
  build: {
    // 当前 IDE 环境会拦截递归删除；跳过清空输出目录以避免构建失败。
    // 产物按内容 hash 命名，index.html 始终指向最新资源，旧资源不影响运行。
    emptyOutDir: false,
  },
});
