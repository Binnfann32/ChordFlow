#!/usr/bin/env node
/**
 * i18n 静态校验（docs/i18n符号键迁移方案.md Phase 0 产出物）
 *
 * 默认 report-only：只报告，不拦构建。
 * 加 --strict 时对「硬错误」返回退出码 1：键缺失、占位符不一致、t() 传了不存在的键。
 *
 * 用法：
 *   node scripts/check-i18n.mjs
 *   node scripts/check-i18n.mjs --strict
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const STRICT = process.argv.includes('--strict');

const CHS = path.join(ROOT, 'src/i18n/locales/chs.ts');
const EN = path.join(ROOT, 'src/i18n/locales/en.ts');

/** 从词典文件里抽出 key -> 文案 */
function readDict(file) {
  const src = fs.readFileSync(file, 'utf8');
  const map = new Map();
  for (const m of src.matchAll(/^\s*'((?:[^'\\]|\\.)*)':\s*'((?:[^'\\]|\\.)*)',\s*$/gm)) {
    map.set(m[1].replace(/\\'/g, "'"), m[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
  }
  return map;
}

const chs = readDict(CHS);
const en = readDict(EN);
const keys = new Set(chs.keys());

const hard = [];
const soft = [];
const stat = {};

/* ---------- 1. 键集合 ---------- */
const missingInEn = [...keys].filter((k) => !en.has(k));
const extraInEn = [...en.keys()].filter((k) => !chs.has(k));
if (missingInEn.length) hard.push(`en 缺 ${missingInEn.length} 个键：${missingInEn.slice(0, 6).join(', ')}…`);
if (extraInEn.length) hard.push(`en 多 ${extraInEn.length} 个未知键：${extraInEn.slice(0, 6).join(', ')}…`);

/* ---------- 2. 占位符一致性 ---------- */
const ph = (s) => new Set([...s.matchAll(/\{(\d+)\}/g)].map((m) => m[1]));
const phBad = [];
for (const k of keys) {
  const a = ph(chs.get(k) ?? '');
  const b = ph(en.get(k) ?? '');
  if (a.size !== b.size || [...a].some((i) => !b.has(i))) phBad.push(k);
}
if (phBad.length) hard.push(`占位符不一致 ${phBad.length} 条：${phBad.slice(0, 6).join(', ')}…`);

/* ---------- 3. 源码调用点 ---------- */
const tsFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.ts$/.test(e.name) && !p.endsWith(path.join('i18n.ts'))) tsFiles.push(p);
  }
})(path.join(ROOT, 'src'));

const unknownKeys = [];
const legacyLiteral = [];
const legacyDynamic = [];
let symbolCalls = 0;
for (const f of tsFiles) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/(?<![A-Za-z0-9_$.])t\('((?:[^'\\]|\\.)*)'/g)) {
    symbolCalls++;
    if (!keys.has(m[1])) unknownKeys.push(`${rel}: ${m[1]}`);
  }
  for (const m of src.matchAll(/(?<![A-Za-z0-9_$.])(?:tr|trf)\('((?:[^'\\]|\\.)*)'/g)) {
    legacyLiteral.push(`${rel}: ${m[1]}`);
  }
  const total = [...src.matchAll(/(?<![A-Za-z0-9_$.])(?:tr|trf)\(/g)].length;
  const lit = [...src.matchAll(/(?<![A-Za-z0-9_$.])(?:tr|trf)\('(?:[^'\\]|\\.)*'/g)].length;
  if (total - lit > 0) legacyDynamic.push(`${rel}: ${total - lit}`);
}
if (unknownKeys.length) hard.push(`t() 用了不存在的键 ${unknownKeys.length} 处：${unknownKeys.slice(0, 4).join(' | ')}`);

/* ---------- 4. index.html 未绑定中文 ---------- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const noScript = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
// 未绑定中文：文本节点要求所在元素的开始标签带 data-i18n / data-i18n-html；属性要求该属性出现在同标签的 data-i18n-attr 里
const unboundText = [];
for (const m of noScript.matchAll(/>([^<>]*[\u4e00-\u9fa5][^<>]*)</g)) {
  const open = noScript.slice(0, m.index).lastIndexOf('<');
  const tag = noScript.slice(open, m.index);
  if (/^<title\b/i.test(tag)) continue; // <title> 由 setLocale 直接写 document.title
  if (!/data-i18n(-html)?="/.test(tag)) unboundText.push(m[1].trim().slice(0, 30));
}
const unboundAttr = [];
for (const tm of noScript.matchAll(/<[a-zA-Z][^>]*>/g)) {
  const tag = tm[0];
  for (const am of tag.matchAll(/\b(data-tip|title|placeholder|aria-label)="[^"]*[\u4e00-\u9fa5][^"]*"/g)) {
    const attr = am[1];
    const binding = tag.match(/data-i18n-attr="([^"]*)"/);
    if (!binding || !new RegExp(`(?:^|;)${attr}:`).test(binding[1])) unboundAttr.push(`${attr} ← ${tag.slice(0, 50)}`);
  }
}
const bound = [...html.matchAll(/data-i18n(-html|-attr)?="/g)].length;

/* ---------- 5. 死键（词典里没人引用） ---------- */
const corpus = [html, ...tsFiles.map((f) => fs.readFileSync(f, 'utf8'))].join('\n');
const dead = [...keys].filter((k) => !corpus.includes(chs.get(k)));

/* ---------- 6. 旧机制残留 ---------- */
const i18nSrc = fs.readFileSync(path.join(ROOT, 'src/i18n.ts'), 'utf8');
const treeWalker = (i18nSrc.match(/TreeWalker/g) ?? []).length;

stat['词典键（chs/en）'] = `${chs.size}/${en.size}`;
stat['符号键调用 t()'] = symbolCalls;
stat['旧轨字面量 tr/trf'] = legacyLiteral.length;
stat['旧轨动态调用 tr/trf(变量)'] = legacyDynamic.reduce((a, s) => a + Number(s.split(': ')[1]), 0);
stat['index.html 未绑定中文 文本 / 属性'] = `${unboundText.length} / ${unboundAttr.length}`;
stat['index.html 已绑定 data-i18n*'] = bound;
stat['无人引用的死键'] = dead.length;
stat['i18n.ts 里 TreeWalker 残留'] = treeWalker;

console.log('— i18n 盘点 —');
for (const [k, v] of Object.entries(stat)) console.log(`  ${k}: ${v}`);

if (hard.length) {
  console.log('\n硬错误（--strict 会失败）：');
  hard.forEach((h) => console.log(`  ✗ ${h}`));
}
if (legacyDynamic.length) {
  console.log('\n仍走旧轨（动态键）的文件：');
  legacyDynamic.slice(0, 12).forEach((d) => console.log(`  · ${d}`));
}
if (dead.length) {
  console.log(`\n死键示例：${dead.slice(0, 8).join(', ')}${dead.length > 8 ? ' …' : ''}`);
}
if (unboundText.length) {
  console.log('\nindex.html 未绑定中文文本：');
  unboundText.slice(0, 12).forEach((t) => console.log(`  · ${t}`));
}
if (unboundAttr.length) {
  console.log('\nindex.html 未绑定中文属性：');
  unboundAttr.slice(0, 12).forEach((t) => console.log(`  · ${t}`));
}
if (soft.length) soft.forEach((s) => console.log(`  ! ${s}`));

console.log(`\n结论：${hard.length ? `${hard.length} 项硬错误` : '无硬错误'}`);
process.exit(STRICT && hard.length ? 1 : 0);
