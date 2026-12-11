#!/usr/bin/env node
/**
 * 预构建全量搜索索引（zh/en/kr 三个 locale），输出到 .search-index/<locale>.json。
 *
 * 背景：npm run docs:build 采用分块构建（scripts/build-chunks.mjs），
 * VitePress 自带的 localSearchPlugin 只会索引「本块」的页面，导致搜索只能搜到 1/N 的内容。
 * 分块构建前先跑本脚本生成全量索引，再由 .vitepress/config.mts 的
 * vp-prebuilt-full-search-index 插件在每块构建里注入，保证任意页面的搜索覆盖全站。
 *
 * 索引格式严格复刻 vitepress@2.0.0-alpha.18 localSearchPlugin 的产出：
 * - MiniSearch({ fields: ['title','titles','text'], storeFields: ['title','titles'] })
 *   （站点的自定义 tokenize 只在客户端查询侧生效，构建索引时 options.miniSearch 为空）
 * - 文档 id = 页面路由（index.md → 目录 /，其余 .md → .html），带锚点则 #anchor
 * - 分节逻辑 = splitPageIntoSections（按 <h1-h6> 标题切分）
 * - 产物 = JSON.stringify(miniSearchInstance) 的字符串（运行侧 loadJSON 反序列化）
 *
 * minisearch 必须用 vitepress 自带的同一份（不声明为直接依赖，避免版本漂移导致
 * 序列化格式与客户端 loadJSON 不兼容）。
 */
import { createMarkdownRenderer } from 'vitepress'
import MiniSearch from 'minisearch'
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname, resolve, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'docs')
const OUT = join(ROOT, '.search-index')
const LOCALES = ['zh', 'en', 'kr']

// ── 复刻 localSearchPlugin.splitPageIntoSections ──────────────────────────
const headingRegex = /<h(\d*).*?>(.*?<a.*? href="#.*?".*?>.*?<\/a>)<\/h\1>/gi
const headingContentRegex = /(.*)<a.*? href="#(.*?)".*?>.*?<\/a>/i

function* splitPageIntoSections(html) {
  const result = html.split(headingRegex)
  result.shift()
  let parentTitles = []
  for (let i = 0; i < result.length; i += 3) {
    const level = parseInt(result[i]) - 1
    const heading = result[i + 1]
    const headingResult = headingContentRegex.exec(heading)
    const title = clearHtmlTags(headingResult?.[1] ?? '').trim()
    const anchor = headingResult?.[2] ?? ''
    const content = result[i + 2]
    if (!title || !content) continue
    let titles = parentTitles.slice(0, level)
    titles[level] = title
    titles = titles.filter(Boolean)
    yield { anchor, titles, text: clearHtmlTags(content) }
    if (level === 0) {
      parentTitles = [title]
    } else {
      parentTitles[level] = title
    }
  }
}
const clearHtmlTags = (str) => str.replace(/<[^>]*>/g, '')

// ── 复刻 localSearchPlugin.getDocId（base='/'，cleanUrls=false）────────────
function getDocId(relFile) {
  let id = '/' + relFile.replace(/\\/g, '/')
  id = id.replace(/(^|\/)index\.md$/, '$1')
  id = id.replace(/\.md$/, '.html')
  return id
}

async function* walkMd(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* walkMd(p)
    else if (extname(e.name) === '.md') yield p
  }
}

const logger = new Proxy({}, { get: () => () => {} })
const md = await createMarkdownRenderer(SRC, {}, '/', logger)

const t0 = Date.now()
const indexes = {}
for (const locale of LOCALES) {
  indexes[locale] = new MiniSearch({
    fields: ['title', 'titles', 'text'],
    storeFields: ['title', 'titles']
  })
}
let pageCount = 0
let sectionCount = 0

for (const locale of LOCALES) {
  for await (const file of walkMd(join(SRC, locale))) {
    const relFile = relative(SRC, file).replace(/\\/g, '/')
    const env = { path: file, relativePath: relFile, cleanUrls: false }
    const html = await md.renderAsync(await readFile(file, 'utf8'), env)
    if (env.frontmatter?.search === false) continue
    const fileId = getDocId(relFile)
    const index = indexes[locale]
    for (const section of splitPageIntoSections(html)) {
      if (!section || !(section.text || section.titles)) break
      const { anchor, text, titles } = section
      index.add({
        id: anchor ? [fileId, anchor].join('#') : fileId,
        text,
        title: titles.at(-1),
        titles: titles.slice(0, -1)
      })
      sectionCount++
    }
    pageCount++
  }
}

mkdir(OUT, { recursive: true })
for (const locale of LOCALES) {
  const json = JSON.stringify(indexes[locale])
  await writeFile(join(OUT, `${locale}.json`), json)
  console.log(
    `[search-index] ${locale}: ${(json.length / 1048576).toFixed(1)}MB 序列化`
  )
}
console.log(
  `[search-index] 完成：${pageCount} 页 / ${sectionCount} 节，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s → ${OUT}`
)
