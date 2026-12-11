import { DefaultTheme, defineConfig } from 'vitepress'
import { readdir, stat } from 'fs/promises'
import { readFileSync } from 'fs'
import { join, extname, basename } from 'path'
import { AI_PROMPT_ZH, AI_PROMPT_PLACEHOLDER } from '../scripts/ai-prompt.mjs'
import { UMAMI_ENABLED, UMAMI_HOST, UMAMI_SITE_HOST, UMAMI_WEBSITE_ID, UMAMI_RECORDER_ENABLED, UMAMI_RECORDER_DOMAINS } from './umami.mjs'

// ── 访问统计：umami tracker（配置单一源在 .vitepress/umami.mjs）──
// 只采页面访问 + 4 个业务事件（事件层在 theme/analytics.ts）；data-domains 限定生产域，
// 本地 dev/preview 不上报；data-exclude-search 不把搜索参数写进 url path。
// recorder.js = 会话回放（186 KB/页）
const UMAMI_HEAD: any[] = []
if (UMAMI_ENABLED) {
  UMAMI_HEAD.push([
    'script',
    {
      src: `${UMAMI_HOST}/script.js`,
      defer: '',
      'data-website-id': UMAMI_WEBSITE_ID,
      'data-domains': UMAMI_SITE_HOST,
      'data-do-not-track': 'true',
      'data-exclude-search': 'true',
      'data-exclude-hash': 'true'
    }
  ])
  if (UMAMI_RECORDER_ENABLED) {
    UMAMI_HEAD.push([
      'script',
      {
        src: `${UMAMI_HOST}/recorder.js`,
        defer: '',
        'data-website-id': UMAMI_WEBSITE_ID,
        'data-domains': UMAMI_RECORDER_DOMAINS
      }
    ])
  }
}



// ── AI 助手入口提示：渲染时注入正文顶部（位于 <main> 正文域内、H1 之前），不写入源文件 ──
const AI_HINT_URL_13 = '/zh/13.Agent%20%E5%BC%80%E5%8F%91%E6%8C%87%E5%BC%95.html'
const AI_HINT_URL_15 = '/zh/15.%E7%94%9F%E6%88%90%E5%89%8D%E4%BF%A1%E6%81%AF%E9%87%87%E9%9B%86%E6%B8%85%E5%8D%95.html'
const AI_HINT_URL_AI = '/zh/00.AI%20%E5%8A%A9%E6%89%8B%E5%85%88%E8%AF%BB/index.md'
const AI_HINT_SKILL = 'https://cnb.cool/inexbot/inexbot-sdk-devkit/-/git/raw/main/11-SKILL%E6%8A%80%E8%83%BD%E5%8C%85/inexbot-sdk-dev/SKILL.md'
const AI_HINT_ZH =
  '<div class="ai-entry-hint">🤖 AI 助手 / 自动化工具：先读 ' +
  `<a href="${AI_HINT_URL_AI}">《AI 助手先读》</a> ` +
  `<a href="${AI_HINT_URL_13}">《Agent 开发指引》</a> ` +
  `<a href="${AI_HINT_URL_15}">《生成前信息采集清单》</a>；机器可读入口 ` +
  '<a href="/llms.txt">/llms.txt</a>；技能包（SKILL）直链：<a href="' + AI_HINT_SKILL + '">SKILL.md</a></div>'
const AI_HINT_EN =
  '<div class="ai-entry-hint">🤖 AI assistants / automation: start with ' +
  `<a href="${AI_HINT_URL_AI}">AI Entry Page</a> · ` +
  `<a href="${AI_HINT_URL_13}">Agent Development Guide</a> · ` +
  `<a href="${AI_HINT_URL_15}">Pre-generation Checklist</a> (zh); index: ` +
  '<a href="/llms.txt">/llms.txt</a>; SKILL: <a href="' + AI_HINT_SKILL + '">SKILL.md</a></div>'
const AI_HINT_SKIP = new Set(['index.md', 'zh/index.md', 'en/index.md', 'kr/index.md'])

function aiEntryHint(md: any) {
  md.core.ruler.push('ai-entry-hint', (state: any) => {
    // 只在整篇文档解析时注入：parseInline（::: 容器标题、行内渲染等）同样会触发 core 规则链，
    // 不过滤会导致每个容器处重复注入（曾致单页出现 7 份提示）
    if (state.inlineMode) return true
    const rel: string = state?.env?.relativePath ?? ''
    if (AI_HINT_SKIP.has(rel)) return true
    // 幂等保护：本篇渲染中已注入过则跳过
    if (
      state.tokens.some(
        (t: any) => t.type === 'html_block' && t.content.includes('ai-entry-hint')
      )
    ) {
      return true
    }
    const text = rel.startsWith('en/') || rel.startsWith('kr/') ? AI_HINT_EN : AI_HINT_ZH
    // 顶部一行（低调样式）：置于正文最前（先于 H1）——专治「只看页面开头」与「抽取被截断」的 Agent
    const top = new state.Token('html_block', '', 0)
    top.block = true
    top.content = text.replace('class="ai-entry-hint"', 'class="ai-entry-hint ai-entry-hint-top"') + '\n'
    state.tokens.unshift(top)
    return true
  })
}

// ── 首页「让 AI 助手自己装上技能包」提示词：源文件只留占位符，构建时替换成可复制的代码块 ──
//    单一源在 scripts/ai-prompt.mjs；改文案只改那一个文件
function aiPromptBlock(md: any) {
  md.core.ruler.push('ai-prompt-block', (state: any) => {
    if (state.inlineMode) return true
    for (const t of state.tokens) {
      if (t.type === 'html_block' && t.content.includes(AI_PROMPT_PLACEHOLDER)) {
        t.type = 'fence'
        t.tag = 'code'
        t.info = 'text'
        t.content = AI_PROMPT_ZH
        t.block = true
      }
    }
    return true
  })
}

// 递归扫描目录生成侧边栏
async function buildSidebar(dir: string, prefix = '', skipDirs: string[] = []): Promise<DefaultTheme.SidebarItem[]> {
  const items: DefaultTheme.SidebarItem[] = []
  const entries = await readdir(dir)

  for (const entry of entries.sort()) {
    if (entry === 'assets' || entry === 'assets_T31' ||
        entry === 'convert_ascii_tables.py' || entry === 'README.md' ||
        skipDirs.includes(entry)) continue

    const fullPath = join(dir, entry)
    const st = await stat(fullPath)

    if (st.isDirectory()) {
      const indexPath = join(fullPath, 'index.md')
      let hasIndex = false
      try {
        const indexStat = await stat(indexPath)
        hasIndex = indexStat.isFile()
      } catch {}

      const dirLink = hasIndex
        ? (prefix ? `${prefix}/${entry}/` : `/${entry}/`)
        : undefined

      const children = await buildSidebar(fullPath, prefix ? `${prefix}/${entry}` : `/${entry}`, skipDirs)
      if (children.length > 0) {
        items.push({
          text: entry,
          collapsed: true,
          link: dirLink,
          items: children
        })
      } else if (hasIndex) {
        items.push({ text: entry, link: dirLink })
      }
    } else if (extname(entry) === '.md') {
      const name = basename(entry, '.md')
      if (name === 'index') continue
      const link = prefix ? `${prefix}/${name}` : `/${name}`
      items.push({ text: name, link })
    }
  }
  return items
}

// 中文分词器
function chineseTokenizer(text: string): string[] {
  const enTokens: string[] = []
  const cnChars: string[] = []
  let currentCn = ''
  for (const ch of text) {
    if (/[\u4e00-\u9fff]/.test(ch)) {
      currentCn += ch
    } else {
      if (currentCn.length > 0) {
        cnChars.push(currentCn)
        if (currentCn.length >= 2) {
          cnChars.push(currentCn.slice(0, 2))
          cnChars.push(currentCn.slice(0, 1))
        }
        currentCn = ''
      }
      if (/[a-zA-Z0-9]/.test(ch)) {
        enTokens.push(ch)
      } else if (enTokens.length > 0) {
        enTokens.push(' ')
      }
    }
  }
  if (currentCn.length > 0) {
    cnChars.push(currentCn)
    if (currentCn.length >= 2) {
      cnChars.push(currentCn.slice(0, 2))
      cnChars.push(currentCn.slice(0, 1))
    }
  }
  return [...enTokens.filter(t => t !== ' '), ...cnChars].filter(t => t.length > 0)
}

const docsDir = join(process.cwd(), 'docs')

// ── 分块构建支持（由 scripts/build-chunks.mjs 驱动）────────────────────────
// VP_CHUNK='{"srcExclude":[...],"outDir":".dist-chunk/x"}' 时只编译部分页面：
// 渲染期存活集随页面数线性增长（VitePress #5134），990 页整体构建会打爆 6GB 构建机，
// 分块后每块 ≤200 页、峰值 <2GB。产物由 build-chunks.mjs 合并回 dist。
const CHUNK: { srcExclude?: string[]; outDir?: string } | null = process.env.VP_CHUNK
  ? JSON.parse(process.env.VP_CHUNK)
  : null

// ── 分块构建的搜索索引注入 ────────────────────────────────────────────────
// VitePress 自带 localSearchPlugin 只索引「本块」页面；VP_SEARCH_INDEX 指向
// scripts/build-search-index.mjs 预构建的全量索引目录时，用 enforce:'pre' 插件
// 抢先提供 @localSearchIndex* 虚拟模块，使每块产物都携带全站索引。
// 各块注入的索引内容完全一致 → 产物哈希相同 → 合并 dist 时自动去重。
function prebuiltSearchIndexPlugin() {
  const dir = process.env.VP_SEARCH_INDEX
  if (!dir) return null
  const LOCALES = ['zh', 'en', 'kr']
  const cache = new Map<string, string>()
  return {
    name: 'vp-prebuilt-full-search-index',
    enforce: 'pre' as const,
    resolveId(id: string) {
      if (id.startsWith('@localSearchIndex')) return '/' + id
    },
    load(id: string) {
      if (!id.startsWith('/@localSearchIndex')) return
      const locale = id.slice('/@localSearchIndex'.length)
      if (!locale) {
        return `export default {${LOCALES.map(
          (l) => `${JSON.stringify(l)}: () => import('@localSearchIndex${l}')`
        ).join(',')}}`
      }
      if (!cache.has(locale)) {
        cache.set(locale, readFileSync(join(dir, `${locale}.json`), 'utf8'))
      }
      return `export default ${JSON.stringify(cache.get(locale))}`
    }
  }
}

// 各语言侧边栏
const zhSidebar = await buildSidebar(join(docsDir, 'zh'), '/zh')
const enSidebar = await buildSidebar(join(docsDir, 'en'), '/en')
const krSidebar = await buildSidebar(join(docsDir, 'kr'), '/kr')

// 搜索配置
function searchOptions(useChineseTokenizer: boolean) {
  return {
    detailedView: true,
    maxResults: 60,
    minLength: 1,
    fields: ['title', 'titles', 'text'] as const,
    storeFields: ['title', 'titles'] as const,
    ...(useChineseTokenizer ? { tokenize: (text: string) => chineseTokenizer(text) } : {}),
    searchOptions: {
      fuzzy: 0.2,
      prefix: true,
      boost: { title: 4, text: 2, titles: 1 }
    }
  }
}

export default defineConfig({
  srcDir: "./docs",
  ...(CHUNK?.srcExclude ? { srcExclude: CHUNK.srcExclude } : {}),
  head: UMAMI_HEAD,
  ignoreDeadLinks: true,
  markdown: {
    config: (md: any) => {
      md.use(aiEntryHint)
      md.use(aiPromptBlock)
    }
  },
  outDir: CHUNK?.outDir ?? "./dist",
  vite: {
    plugins: [prebuiltSearchIndexPlugin()].filter(Boolean)
  },
  sitemap: {
    hostname: 'https://open.inexbot.com'
  },
  themeConfig: {
    i18nRouting: false,
    search: {
      provider: 'local',
      options: searchOptions(true)
    }
  },
  locales: {
    zh: {
      label: '中文',
      lang: 'zh-CN',
      title: '纳博特科技开放平台',
      description: '纳博特科技官方SDK文档',
      themeConfig: {
        nav: [
          { text: '首页', link: '/zh/' },
          { text: '入门指南', link: '/zh/02.入门指南' },
          {
            text: '开发文档',
            items: [
              { text: '上位机', link: '/zh/04.上位机/' },
              { text: 'JSON协议', link: '/zh/05.JSON-协议/' },
              { text: '控制器', link: '/zh/06.控制器/' },
              { text: '示教器', link: '/zh/07.示教器/' },
              { text: 'ROS', link: '/zh/08.ROS/' },
            ]
          }
        ],
        socialLinks: [
          { icon: 'github', link: 'https://github.com/inexbot/inexbot-sdk' }
        ],
        sidebar: zhSidebar,
        search: {
          provider: 'local',
          options: searchOptions(true)
        }
      }
    },
    en: {
      label: 'English',
      lang: 'en-US',
      title: 'iNexBot Open Platform',
      description: 'iNexBot Official SDK Documentation',
      themeConfig: {
        nav: [
          { text: 'Home', link: '/en/' },
          { text: 'Getting Started', link: '/en/02.Getting-Started' },
          {
            text: 'Documentation',
            items: [
              { text: 'Host Computer', link: '/en/04.Host-Computer/' },
              { text: 'JSON Protocol', link: '/en/05.JSON-Protocol/' },
              { text: 'Controller', link: '/en/06.Controller/' },
              { text: 'Teach Pendant', link: '/en/07.Teach-Pendant/' },
              { text: 'ROS', link: '/en/08.ROS/' },
            ]
          }
        ],
        socialLinks: [
          { icon: 'github', link: 'https://github.com/inexbot/inexbot-sdk' }
        ],
        sidebar: enSidebar,
        search: {
          provider: 'local',
          options: searchOptions(false)
        }
      }
    },
    kr: {
      label: '한국어',
      lang: 'ko-KR',
      title: 'iNexBot 오픈 플랫폼',
      description: 'iNexBot 공식 SDK 문서',
      themeConfig: {
        nav: [
          { text: '홈', link: '/kr/' },
          { text: '시작하기', link: '/kr/02.시작하기' },
          {
            text: '문서',
            items: [
              { text: '호스트 컴퓨터', link: '/kr/04.호스트-컴퓨터/' },
              { text: 'JSON 프로토콜', link: '/kr/05.JSON-프로토콜/' },
              { text: '컨트롤러', link: '/kr/06.컨트롤러/' },
              { text: '티치 펜던트', link: '/kr/07.티치-펜던트/' },
              { text: 'ROS', link: '/kr/08.ROS/' },
            ]
          }
        ],
        socialLinks: [
          { icon: 'github', link: 'https://github.com/inexbot/inexbot-sdk' }
        ],
        sidebar: krSidebar,
        search: {
          provider: 'local',
          options: searchOptions(false)
        }
      }
    }
  }
})
