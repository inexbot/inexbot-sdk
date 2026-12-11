#!/usr/bin/env node
/**
 * 分块构建：把 990 页的文档站拆成 ≤200 页的若干块，逐块 vitepress build，
 * 再把产物合并回 dist。替代单次 `vitepress build`。
 *
 * 为什么：VitePress 渲染/打包期的存活集随页面数线性增长（vuejs/vitepress#5134），
 * 全量构建峰值 ~6.6GB（GC 毛刺），超出 EdgeOne 标准构建机（4C6G）被 SIGKILL（exit 137）。
 * 分块后单块峰值 <2GB，任何 4GB+ 的构建机都能过。
 *
 * 合并要点（各块产物在 dist 里取并集）：
 * - 页面/附件/静态文件：块间互不相交或内容一致，直接覆盖拷贝；
 * - hashmap.json：各块只含本块页面，取并集；
 * - sitemap.xml：各块是子集，按 <url> 块去重合并；
 * - HTML 内联 window.__VP_HASH_MAP__：各块只含本块页面，合并后统一回写，
 *   保证跨块的 SPA 导航也能命中页面哈希（否则只能整页跳转）。
 * 最后做资产引用完整性检查：HTML 里引用的每个 assets/ 文件必须存在。
 *
 * 用法：node scripts/build-chunks.mjs   （npm run docs:build 已接）
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync, rmSync, mkdirSync, cpSync, readdirSync,
  readFileSync, writeFileSync, statSync
} from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STAGE = join(ROOT, '.dist-chunk')
const DIST = join(ROOT, 'dist')

// ── 分块定义 ──────────────────────────────────────────────────────────────
// 单元 = 页面目录分组（globs 相对 docs/），所有单元互不相交且覆盖全部 md。
// 块 = 若干单元；每块页面数控制在 ≤200（实测内存与页面数线性相关）。
const UNITS = {
  'zh-json-22-24': ['zh/05.JSON-协议/01.RTL-22.07/**', 'zh/05.JSON-协议/02.RTL-24.03/**'],
  'zh-json-25-wk': ['zh/05.JSON-协议/03.RTL-25.01/**', 'zh/05.JSON-协议/04.dev-wk/**'],
  'zh-json-rt-pc': ['zh/05.JSON-协议/05.dev-rt/**', 'zh/04.上位机/**'],
  'zh-rest': [
    'zh/00.AI 助手先读/**', 'zh/06.控制器/**', 'zh/07.示教器/**', 'zh/08.ROS/**',
    'zh/09.主站库/**', 'zh/10.HAL/**', 'zh/*.md'
  ],
  en: ['en/**'],
  kr: ['kr/**']
}
const CHUNKS = [
  ['zh-json-22-24'], ['zh-json-25-wk'], ['zh-json-rt-pc'],
  ['zh-rest'], ['en'], ['kr']
]

const t0 = Date.now()
const log = (...a) => console.log(`[build-chunks]`, ...a)

// ── 1. 预构建全量搜索索引（各块共享，见 scripts/build-search-index.mjs）──
log('预构建全量搜索索引 …')
const idx = spawnSync('node', [join(ROOT, 'scripts', 'build-search-index.mjs')], {
  cwd: ROOT,
  stdio: 'inherit'
})
if (idx.status !== 0) {
  console.error(`[build-chunks] ✗ 搜索索引预构建失败（exit ${idx.status}）`)
  process.exit(idx.status ?? 1)
}

// ── 2. 逐块构建 ───────────────────────────────────────────────────────────
rmSync(STAGE, { recursive: true, force: true })
mkdirSync(STAGE, { recursive: true })

const allUnits = Object.keys(UNITS)
for (const units of CHUNKS) {
  const name = units.join('+')
  const srcExclude = allUnits
    .filter((u) => !units.includes(u))
    .flatMap((u) => UNITS[u])
  const outDir = relative(ROOT, join(STAGE, name))
  log(`── 构建块 ${name}（排除 ${srcExclude.length} 组）→ ${outDir}`)
  const res = spawnSync('npx', ['vitepress', 'build'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      VP_CHUNK: JSON.stringify({ srcExclude, outDir }),
      VP_SEARCH_INDEX: join(ROOT, '.search-index'),
      NODE_OPTIONS: '--max-old-space-size=2048'
    }
  })
  if (res.status !== 0) {
    console.error(`[build-chunks] ✗ 块 ${name} 构建失败（exit ${res.status}）`)
    process.exit(res.status ?? 1)
  }
}

// ── 2. 合并产物 ───────────────────────────────────────────────────────────
log('合并产物 …')
rmSync(DIST, { recursive: true, force: true })
mkdirSync(DIST, { recursive: true })
const stagingDirs = CHUNKS.map((u) => join(STAGE, u.join('+')))
for (const dir of stagingDirs) {
  cpSync(dir, DIST, { recursive: true })
}

// ── 3a. hashmap.json 并集 ─────────────────────────────────────────────────
const hashMap = {}
for (const dir of stagingDirs) {
  const f = join(dir, 'hashmap.json')
  if (existsSync(f)) Object.assign(hashMap, JSON.parse(readFileSync(f, 'utf8')))
}
if (Object.keys(hashMap).length) {
  writeFileSync(join(DIST, 'hashmap.json'), JSON.stringify(hashMap))
  log(`hashmap.json：${Object.keys(hashMap).length} 个页面哈希`)
}

// ── 3b. sitemap.xml 合并（按 <url> 块去重，保持首见顺序）────────────────────
const urlBlocks = new Map()
let sitemapHead = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
for (const dir of stagingDirs) {
  const f = join(dir, 'sitemap.xml')
  if (!existsSync(f)) continue
  const xml = readFileSync(f, 'utf8')
  for (const m of xml.matchAll(/<url>[\s\S]*?<\/url>/g)) {
    const loc = /<loc>([^<]*)<\/loc>/.exec(m[0])?.[1]
    if (loc && !urlBlocks.has(loc)) urlBlocks.set(loc, m[0])
  }
}
if (urlBlocks.size) {
  writeFileSync(
    join(DIST, 'sitemap.xml'),
    sitemapHead + [...urlBlocks.values()].join('\n') + '\n</urlset>\n'
  )
  log(`sitemap.xml：${urlBlocks.size} 条 URL`)
}

// ── 3c. HTML 内联 __VP_HASH_MAP__ 统一为全量并集 ────────────────────────────
const inlineMap = {}
for (const dir of stagingDirs) {
  const htmls = []
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.html')) htmls.push(p)
    }
  }
  walk(dir)
  for (const h of htmls) {
    const m = /window\.__VP_HASH_MAP__=JSON\.parse\((".*?")\);/.exec(readFileSync(h, 'utf8'))
    if (m) {
      Object.assign(inlineMap, JSON.parse(JSON.parse(m[1])))
      break // 每块的 HTML 共享同一份块内映射，取一个即可
    }
  }
}
if (Object.keys(inlineMap).length) {
  const replacement =
    `window.__VP_HASH_MAP__=JSON.parse(${JSON.stringify(JSON.stringify(inlineMap))});`
  let patched = 0
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.html')) {
        const html = readFileSync(p, 'utf8')
        const next = html.replace(/window\.__VP_HASH_MAP__=JSON\.parse\(".*?"\);/, replacement)
        if (next !== html) {
          writeFileSync(p, next)
          patched++
        }
      }
    }
  }
  walk(DIST)
  log(`__VP_HASH_MAP__：${Object.keys(inlineMap).length} 条，回写 ${patched} 个 HTML`)
}

// ── 4. 资产引用完整性检查 ─────────────────────────────────────────────────
let htmlCount = 0
const missing = []
const walkCheck = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name)
    if (e.isDirectory()) walkCheck(p)
    else if (e.name.endsWith('.html')) {
      htmlCount++
      const html = readFileSync(p, 'utf8')
      for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const u = m[1]
        if (!u.includes('/assets/') && !u.startsWith('assets/')) continue
        const rel = u.replace(/^https?:\/\/[^/]+/, '').split(/[?#]/)[0].replace(/^\//, '')
        if (!existsSync(join(DIST, rel))) missing.push(`${relative(DIST, p)} → ${u}`)
      }
    }
  }
}
walkCheck(DIST)

// ── 5. 收尾 ───────────────────────────────────────────────────────────────
rmSync(STAGE, { recursive: true, force: true })

const totalFiles = (() => {
  let n = 0
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name))
      else n++
    }
  }
  walk(DIST)
  return n
})()

log(`完成：${CHUNKS.length} 块，HTML ${htmlCount} 个，产物文件 ${totalFiles} 个，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s`)
if (missing.length) {
  console.error(`[build-chunks] ✗ 资产引用缺失 ${missing.length} 处：`)
  for (const m of missing.slice(0, 20)) console.error('   • ' + m)
  process.exit(1)
}
log('资产引用完整性 ✓')
