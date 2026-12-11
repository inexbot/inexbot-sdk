#!/usr/bin/env node
/**
 * edgeone.json 预检 —— 提交前跑一次，避免再次因配置本身导致部署失败。
 *
 * 背景（2026-12-10 实测）：EdgeOne 限制 redirects ≤ 100 条，本文件曾涨到 184 条，
 * 导致推送后站点部署失败、线上静默冻在旧版本（表现为「推送成功但页面不更新」）。
 * 同时发现两类隐性坏规则：source 路径从未存在过（永不命中的空转规则，白占配额）、
 * 以及把 C++ 里 + 写成 %2B%2B（EdgeOne 按解码后路径匹配，故永不命中）。
 *
 * 用法：
 *   node scripts/check-edgeone.mjs            # 常规检查，空转规则记为警告
 *   node scripts/check-edgeone.mjs --strict   # 空转也计为错误
 *   node scripts/check-edgeone.mjs --no-git   # 跳过 git 历史核验（更快）
 *
 * 退出码：0 = 通过；1 = 有问题
 */
import { readFileSync, existsSync, statSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CONF = join(ROOT, 'edgeone.json')
const DOCS = join(ROOT, 'docs')

const args = process.argv.slice(2)
const STRICT = args.includes('--strict')
const NO_GIT = args.includes('--no-git')

const LIMIT = 100          // EdgeOne 官方上限
const errors = []
const warns = []

const fail = (m) => errors.push(m)
const warn = (m) => warns.push(m)

// ---------- 读取 ----------
let rules
try {
  rules = JSON.parse(readFileSync(CONF, 'utf8')).redirects
} catch (e) {
  console.error(`✗ 无法解析 edgeone.json: ${e.message}`)
  process.exit(1)
}
if (!Array.isArray(rules)) {
  console.error('✗ edgeone.json 缺少 redirects 数组')
  process.exit(1)
}

// ---------- A. 数量上限 ----------
if (rules.length > LIMIT) {
  fail(`redirects 数量 ${rules.length} 超过 EdgeOne 上限 ${LIMIT}（需删 ${rules.length - LIMIT} 条）`)
}

// ---------- B. 结构完整性 ----------
rules.forEach((r, i) => {
  for (const k of ['source', 'destination', 'statusCode']) {
    if (!(k in r)) fail(`#${i} 缺少字段 ${k}`)
  }
  if (!/^(301|302|307|308)$/.test(String(r.statusCode))) {
    fail(`#${i} statusCode 非常规值 ${r.statusCode}`)
  }
  if (typeof r.source === 'string' && r.source.length > 500) fail(`#${i} source 超过 500 字符`)
  if (typeof r.destination === 'string' && r.destination.length > 500) fail(`#${i} destination 超过 500 字符`)
})

// ---------- C. 编码规范 ----------
// C0: source/destination 只允许 EdgeOne 校验器接受的字符集（2026-12-11 实测：字面 ( ) 触发
//     "char match error"，配置校验失败、部署整体失败；( ) 只能改写成 * 通配或 %28%29）。
//     允许：字母数字 + RFC3986 未保留字符 + %-编码 + 路径/查询分隔符 + 通配 *，禁止其余一切。
// C1: + 不应被编码成 %2B：实测 source 与请求路径按原始形态精确比对（%2B%2B 不命中字面 ++），
//     C++ 直接写字面 +（+ 在 URL 路径中合法）
// C2: 中文不应裸写（应百分号编码）
// C3: 空格不应裸写
const hasCJK = (s) => /[\u4e00-\u9fff\uac00-\ud7af]/.test(s)
const ALLOWED = /^[A-Za-z0-9\-._~%!$&'*+,;=:@/?#\[\]*]+$/
rules.forEach((r, i) => {
  for (const k of ['source', 'destination']) {
    const v = r[k]
    if (typeof v !== 'string') continue
    if (!ALLOWED.test(v)) {
      const bad = [...new Set((v.match(/[^A-Za-z0-9\-._~%!$&'*+,;=:@/?#\[\]*]/g) || []))].join('')
      fail(`#${i} ${k} 含 EdgeOne 不接受的字符 [${bad}]（( ) 等须写成 * 通配或 %28%29）：${v.slice(0, 70)}`)
    }
    if (v.includes('%2B') || v.includes('%2b')) {
      fail(`#${i} ${k} 里 + 被编码成 %2B（EdgeOne 按解码后路径匹配，永不命中）：${v.slice(0, 70)}`)
    }
    if (hasCJK(v)) {
      fail(`#${i} ${k} 含未编码中文/韩文：${v.slice(0, 70)}`)
    }
    if (v.includes(' ')) {
      fail(`#${i} ${k} 含未编码空格：${v.slice(0, 70)}`)
    }
  }
  // 通配符：source 最多一个 *（EdgeOne 规则）；用 * 规避字面括号时须确认前缀唯一
  if (typeof r.source === 'string' && (r.source.match(/\*/g) || []).length > 1) {
    fail(`#${i} source 含多个通配符 *（EdgeOne 只允许一个）：${r.source.slice(0, 70)}`)
  }
})

// ---------- D. 循环检测 ----------
// destination 若被任意 source 再次匹配，会造成重定向环路
const toRegex = (src) => {
  const esc = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pat = esc
    .replace(/:page|:name/g, '[^/]+')
    .replace(/:splat/g, '.*')
    .replace(/\\\*/g, '.*')
  return new RegExp('^' + pat + '/?$')
}
const compiled = rules.map((r) => ({ src: r.source, re: toRegex(r.source) }))
rules.forEach((r, i) => {
  const d = r.destination
  if (!d || !d.startsWith('/') || d.includes(':')) return   // 含变量 / 外链，跳过
  const hit = compiled.find((c) => c.re.test(d))
  if (hit) {
    fail(`#${i} 循环风险：destination ${d.slice(0, 60)} 会被 source ${hit.src.slice(0, 60)} 再次匹配`)
  }
})

// ---------- E. 目标页面存在性 ----------
const urlToDoc = (u) => {
  let p
  try { p = decodeURIComponent(u.split('?')[0].split('#')[0]) } catch { return null }
  if (!p.startsWith('/zh/') && !p.startsWith('/en/') && !p.startsWith('/kr/')) return null
  const rel = p.replace(/^\//, '')
  if (rel.endsWith('.html')) return join(DOCS, rel.slice(0, -5) + '.md')
  if (rel.endsWith('.md')) return join(DOCS, rel)
  return join(DOCS, rel + '.md')
}
rules.forEach((r, i) => {
  const d = r.destination
  if (!d || !d.startsWith('/') || d.includes(':')) return
  const p = urlToDoc(d)
  if (p && !existsSync(p) && !existsSync(p.replace(/\.md$/, '/index.md'))) {
    warn(`#${i} destination 指向不存在的页面：${decodeURIComponent(d).slice(0, 70)}`)
  }
})

// ---------- F. 空转规则：source 在 git 历史里是否存在过 ----------
if (!NO_GIT) {
  let hist = null
  try {
    // 一次性拿到历史上出现过的所有路径
    // 注意：必须关闭 quotepath，否则中文路径会被输出成 \346\212\200 八进制转义，比对全不中
    const out = execSync('git -c core.quotepath=false log --all --pretty=format: --name-only', {
      cwd: ROOT, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8',
    })
    hist = new Set(out.split('\n').map((s) => s.trim()).filter((s) => s.startsWith('docs/')))
  } catch {
    warn('无法读取 git 历史，跳过空转规则核验（可用 --no-git 显式跳过）')
  }
  if (hist && hist.size) {
    const cands = (src) => {
      if (/[*:]/.test(src)) return null          // 通配规则不判
      const p = urlToDoc(src)
      if (!p) return null
      const rel = p.slice(DOCS.length + 1).replace(/\\/g, '/')
      const base = 'docs/' + rel
      return base.endsWith('.md')
        ? [base, base.replace(/\.md$/, '/index.md')]
        : [base]
    }
    let idle = 0
    rules.forEach((r, i) => {
      const c = cands(r.source)
      if (!c) return
      if (!c.some((x) => hist.has(x))) {
        idle++
        const msg = `#${i} 空转规则：source 路径在 git 历史中从未存在（永不命中，白占配额）${decodeURIComponent(r.source).slice(0, 60)}`
        STRICT ? fail(msg) : warn(msg)
      }
    })
    if (idle && !STRICT) {
      warn(`共 ${idle} 条疑似空转规则（用 --strict 可将其视为错误）`)
    }
  }
}

// ---------- 输出 ----------
const bar = '─'.repeat(66)
console.log(bar)
console.log(' edgeone.json 预检')
console.log(bar)
console.log(` 文件    : ${CONF.replace(ROOT + '/', '')}`)
console.log(` 规则数  : ${rules.length} / ${LIMIT}（余量 ${LIMIT - rules.length}）`)
console.log('')

if (errors.length) {
  console.log(` ✗ 错误 ${errors.length} 项：`)
  for (const e of errors) console.log('   • ' + e)
}
if (warns.length) {
  console.log(` ⚠ 警告 ${warns.length} 项：`)
  for (const w of warns.slice(0, 30)) console.log('   • ' + w)
  if (warns.length > 30) console.log(`   … 另有 ${warns.length - 30} 项`)
}
if (!errors.length && !warns.length) console.log(' ✓ 全部通过')

console.log('')
console.log(bar)
process.exit(errors.length ? 1 : 0)
