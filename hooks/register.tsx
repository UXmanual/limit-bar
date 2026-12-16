import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Limit } from '../types'

// 프롬프트 위 한 줄에 Claude(✻)와 Codex(◈)의 5시간 / 7일 한도를 보여준다(사용 %와 초기화까지 남은 시간).
// Codex 값은 ~/.codex/sessions 의 가장 최근 세션 기록에 남은 rate_limits 숫자만 읽는다(대화 내용·로그인 정보는 열지 않는다).
// 다른 값(모델, 컨텍스트, 서브에이전트 등)은 일부러 그리지 않는다.
// 항상 한 줄이다. 넓으면 게이지까지, 좁아지면 게이지를 빼고, 더 좁으면 남은 시간도 빼고, 그래도 넘치면 끝을 …으로 줄인다.

const limits = atom({ plugin: 'limit-bar', key: 'limits' } as const, [] as Limit[])
// Codex 구독 한도(세션 기록에서 읽음). 없으면 빈 배열이고 그 부분은 그리지 않는다.
const codexLimits = atom({ plugin: 'limit-bar', key: 'codex' } as const, [] as Limit[])
const CLAUDE_ICON = 'Claude'
const CODEX_ICON = 'Codex'
// 이름 색: Claude 는 브랜드 주황, Codex 는 로고 그라데이션(#3941ff→#7a9dff→#b1a7ff)의 중간 파랑(게이지 색과 헷갈리지 않게 이름에만 쓴다).
const CLAUDE_TINT = '#d97757'
const CODEX_TINT = '#7a9dff'
// 남은 시간이 줄어드는 것을 그리려고 주기적으로 다시 그리게 하는 값
const tick = atom({ plugin: 'limit-bar', key: 'tick' } as const, 0)
// 오른쪽 토글 버튼으로 고른 언어. null이면 설정(language)이나 기기 언어를 따른다. 세션이 바뀌어도 기억한다.
const langChoice = atom({ plugin: 'limit-bar', key: 'lang' } as const, null as 'en' | 'ko' | null)
const STORE_KEY = 'language'
const TOGGLE_WIDTH = 6

type Lang = 'en' | 'ko'

// 표시 언어. 'auto'면 기기 언어가 한국어일 때만 한국어, 그 외는 영어. 못 읽으면 영어.
function resolveLang(setting: unknown): Lang {
  if (setting === 'ko' || setting === 'en') return setting
  try {
    const locale = String(Intl.DateTimeFormat().resolvedOptions().locale || '')
    return locale.toLowerCase().startsWith('ko') ? 'ko' : 'en'
  } catch {
    return 'en'
  }
}

const WINDOWS: Record<Lang, Record<string, string>> = {
  en: { five_hour: '5h', seven_day: '7d' },
  ko: { five_hour: '5시간', seven_day: '7일' },
}
const ORDER = ['five_hour', 'seven_day']
const BAR_WIDTH = 8
// 터미널은 ▮ 문자로, 앱(데스크톱 등)은 얇은 막대 그림(SVG)으로 게이지를 그린다. 숫자는 게이지가 차지하는 칸 수.
const APP_BAR_WIDTHS = [6, 5, 4]
const TERMINAL_BAR_WIDTHS = [8, 6, 5, 4, 3]
const GAUGE_CELL_PX = 7
const GAUGE_HEIGHT_PX = 6
const SEPARATOR = '  │  '
const LEFT_PADDING = 1

function pick(rateLimits: readonly { kind: string; percentUsed: number; resetsAt?: string }[]): Limit[] {
  return rateLimits
    .filter(r => r.kind in WINDOWS.en)
    .map(r => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: r.resetsAt }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))
}

function bar(percent: number): string {
  const filled = Math.max(0, Math.min(BAR_WIDTH, Math.round((percent / 100) * BAR_WIDTH)))
  return '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled)
}

// 사용량이 올라갈수록 초록 → 노랑 → 주황 → 빨강으로 조금씩 이어서 변한다(구간 없이 연속).
const STOPS: [number, [number, number, number]][] = [
  [0, [74, 222, 128]],
  [40, [250, 204, 21]],
  [70, [251, 146, 60]],
  [100, [239, 68, 68]],
]

function color(percent: number): string {
  const p = Math.max(0, Math.min(100, percent))
  for (let i = 1; i < STOPS.length; i++) {
    const hi = STOPS[i]
    const lo = STOPS[i - 1]
    if (!hi || !lo) continue
    const [p1, c1] = hi
    if (p <= p1) {
      const [p0, c0] = lo
      const t = (p - p0) / (p1 - p0)
      const rgb = [0, 1, 2].map(k => Math.round((c0[k] ?? 0) + ((c1[k] ?? 0) - (c0[k] ?? 0)) * t))
      return '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('')
    }
  }
  return '#ef4444'
}

// 둥근 얇은 막대: 옅은 회색 바탕 위에 사용량만큼 색을 채운다.
function gaugeSvg(percent: number, width: number): string {
  const h = GAUGE_HEIGHT_PX
  const p = Math.max(0, Math.min(100, percent))
  // 1% 처럼 아주 작은 값도 점 하나(높이만큼)는 보이게 한다.
  const filled = p > 0 ? Math.max(h, Math.round((p / 100) * width)) : 0
  const rect = (w: number, fill: string) => `<rect width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/>`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}">` +
    rect(width, 'rgba(128,128,128,0.35)') +
    (filled > 0 ? rect(filled, color(p)) : '') +
    '</svg>'
  )
}

// ko: 5일 6시간 남음 / 4시간 13분 남음 / 7분 남음    en: 5d 6h left / 4h 13m left / 7m left
function remaining(resetsAt: string | undefined, now: number, lang: Lang): string {
  if (!resetsAt) return ''
  const ms = Date.parse(resetsAt) - now
  if (!(ms > 0)) return lang === 'ko' ? '곧 초기화' : 'resetting soon'
  const minutes = Math.floor(ms / 60000)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (lang === 'ko') {
    if (days >= 1) return `${days}일 ${hours % 24}시간 남음`
    if (hours >= 1) return `${hours}시간 ${minutes % 60}분 남음`
    return `${Math.max(1, minutes)}분 남음`
  }
  if (days >= 1) return `${days}d ${hours % 24}h left`
  if (hours >= 1) return `${hours}h ${minutes % 60}m left`
  return `${Math.max(1, minutes)}m left`
}

// 터미널 칸 수: 한글 같은 전각 글자는 2칸, 나머지는 1칸으로 센다.
function cells(text: string): number {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    const isWide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xff00 && c <= 0xff60)
    n += isWide ? 2 : 1
  }
  return n
}

type Piece = { text: string; kind: 'icon' | 'label' | 'value' | 'dim' | 'sep' | 'track' | 'gauge'; percent?: number; tint?: string }
type Detail = 'bar' | 'barshort' | 'text' | 'compact'

function pieces(groups: { icon: string; tint: string; rows: Limit[] }[], now: number, detail: Detail, lang: Lang, barWidth: number = BAR_WIDTH, graphic = false): Piece[] {
  const out: Piece[] = []
  groups.forEach((g, gi) => {
    if (gi > 0) out.push({ text: SEPARATOR, kind: 'sep' })
    // 한 쪽만 보일 때(예: Codex 가 없는 PC)는 이름을 붙이지 않아 예전 모양 그대로 나온다.
    // 이름과 5시간 사이도 가운데 점으로 띄워서 답답해 보이지 않게 한다.
    // (점은 이름 색이 아니라 다른 구분점처럼 옅게 그린다.)
    if (g.icon) {
      out.push({ text: g.icon, kind: 'icon', tint: g.tint })
      out.push({ text: ' · ', kind: 'sep' })
    }
    g.rows.forEach((r, i) => {
      // 5시간/7일 사이 구분은 박스 문자(┆)가 줄 높이를 꽉 채워 튀어서, 가운데 점(·)으로 바꿨다.
      if (i > 0) out.push({ text: detail === 'compact' ? '  ' : ' · ', kind: 'sep' })
      out.push({ text: WINDOWS[lang][r.kind] ?? r.kind, kind: 'label' })
      if (detail === 'bar' || detail === 'barshort') {
        // 채워진 칸은 사용량 색, 빈 칸은 같은 모양을 아주 흐린 배경 색으로 따로 그려서 확실히 구분한다.
        // 게이지 칸은 █ 대신 ▮ 를 쓴다: █ 는 줄 높이를 꽉 채워서 글자보다 3px 아래로 쏠려 보였고, ▮ 는 글자 높이라 세로 가운데가 맞는다(칸 사이 틈은 글자 모양 때문에 남는다).
        const filled = Math.max(0, Math.min(barWidth, Math.round((r.percentUsed / 100) * barWidth)))
        out.push({ text: ' ', kind: 'dim' })
        if (graphic) {
          // 그림 게이지 자리: 공백은 폭 계산용이다.
          out.push({ text: ' '.repeat(barWidth), kind: 'gauge', percent: r.percentUsed })
        } else {
          if (filled > 0) out.push({ text: '▮'.repeat(filled), kind: 'value', percent: r.percentUsed })
          if (filled < barWidth) out.push({ text: '▮'.repeat(barWidth - filled), kind: 'track' })
        }
      }
      out.push({ text: ` ${Math.round(r.percentUsed)}%`, kind: 'value', percent: r.percentUsed })
      if (detail === 'bar' || detail === 'text') {
        const left = remaining(r.resetsAt, now, lang)
        if (left) out.push({ text: ` · ${left}`, kind: 'dim' })
      }
    })
  })
  return out
}

// Codex 가 남긴 세션 기록(rollout-*.jsonl)의 마지막 rate_limits 에서 5시간(300분)/7일(10080분) 사용률을 읽는다.
// 기록은 Codex 를 실행할 때만 갱신되므로, 초기화 시각이 이미 지났으면 그 창은 0% 로 본다.
const RATE_RE =
  /"primary":\{"used_percent":([\d.]+),"window_minutes":(\d+),"resets_at":(\d+)\},"secondary":\{"used_percent":([\d.]+),"window_minutes":(\d+),"resets_at":(\d+)\}/g

async function newestDesc($: any, dir: string): Promise<string[]> {
  const entries = await $.fs.list(dir)
  return entries.map((e: { name: string }) => e.name).sort().reverse()
}

async function readCodex($: any, now: number): Promise<Limit[]> {
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    if (!home) return []
    const root = `${home}/.codex/sessions`
    const files: string[] = []
    for (const y of await newestDesc($, root)) {
      for (const m of await newestDesc($, `${root}/${y}`)) {
        for (const d of await newestDesc($, `${root}/${y}/${m}`)) {
          for (const f of await newestDesc($, `${root}/${y}/${m}/${d}`)) {
            if (f.endsWith('.jsonl')) files.push(`${root}/${y}/${m}/${d}/${f}`)
            if (files.length >= 4) break
          }
          if (files.length >= 4) break
        }
        if (files.length >= 4) break
      }
      if (files.length >= 4) break
    }
    for (const file of files) {
      const { size } = await $.fs.stat(file)
      const offset = Math.max(0, size - 200000)
      const text: string = await $.fs.read(file, { offset, length: size - offset })
      let last: RegExpExecArray | null = null
      for (const m of text.matchAll(RATE_RE)) last = m as unknown as RegExpExecArray
      if (!last) continue
      const make = (kind: string, used: string, resetSec: string): Limit => {
        const reset = Number(resetSec) * 1000
        const expired = reset <= now
        return {
          kind,
          percentUsed: expired ? 0 : Number(used),
          resetsAt: expired ? undefined : new Date(reset).toISOString(),
        }
      }
      return [make('five_hour', last[1] ?? '0', last[3] ?? '0'), make('seven_day', last[4] ?? '0', last[6] ?? '0')]
    }
  } catch {
    // 못 읽으면 Codex 부분은 그리지 않는다.
  }
  return []
}

export const register: Register = (on, options) => {
  const defaultLang = resolveLang(options?.language)

  on('session.start', async ($, e, next) => {
    // 지난번에 토글로 골라 둔 언어가 있으면 이어서 쓴다.
    const saved = await $.store.get(STORE_KEY)
    if (saved === 'en' || saved === 'ko') await update($, langChoice, () => saved)
    // 첫 응답 전에도 이미 읽힌 값이 있으면 바로 채운다.
    const usage = await $.session.usage()
    await update($, limits, () => pick(usage.rateLimits))
    const refreshCodex = async () => {
      const rows = await readCodex($, await $.clock.now())
      await update($, codexLimits, () => rows)
    }
    void refreshCodex()
    // 1분마다 다시 그려서 남은 시간을 갱신하고 Codex 한도도 다시 읽는다.
    $.clock.every(60000, () => {
      void update($, tick, n => n + 1)
      void refreshCodex()
    })
    return next(e)
  })

  // 한도 창의 % 가 1포인트 이상 움직이거나 턴이 끝날 때마다 엔진이 밀어 준다.
  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      await update($, limits, () => pick(e.rateLimits))
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const rows = await read($, limits)
    const codexRows = await read($, codexLimits)
    void (await read($, tick))
    // 둘 다 읽힌 값이 없으면 줄 자체를 그리지 않는다.
    if ((rows.length === 0 && codexRows.length === 0) || e.props.hasSurvey) return next(e)
    const groups: { icon: string; tint: string; rows: Limit[] }[] = []
    if (rows.length > 0) groups.push({ icon: CLAUDE_ICON, tint: CLAUDE_TINT, rows })
    if (codexRows.length > 0) groups.push({ icon: CODEX_ICON, tint: CODEX_TINT, rows: codexRows })
    if (groups.length === 1 && groups[0]) groups[0].icon = ''

    const now = await $.clock.now()
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    // 그림(SVG)은 터미널에는 없다.
    const Svg = e.surface !== 'terminal' && 'Svg' in ui ? ui.Svg : undefined
    const chosen = await read($, langChoice)
    const lang: Lang = chosen ?? defaultLang

    // 줄이 들어갈 칸 수에 맞춰, 게이지가 있는 모양이 들어가면 그걸, 아니면 글자만 보여준다.
    // 오른쪽 끝에 언어 토글 버튼 자리를 남긴다.
    const room = Math.max(10, (e.props.bodyColumns ?? 80) - LEFT_PADDING - TOGGLE_WIDTH)
    const graphic = Svg !== undefined
    const barWidths = graphic ? APP_BAR_WIDTHS : TERMINAL_BAR_WIDTHS
    const width = (ps: Piece[]) => ps.reduce((n, p) => n + cells(p.text), 0)
    // 게이지+남은 시간 → 게이지만(남은 시간 생략) → 글자만 → 압축 순서로 줄인다. Claude 와 Codex 가 둘 다 있으면 첫 모양은 약 140칸이 필요해서
    // 보통 창에선 안 들어가므로, 게이지를 유지하는 두 번째 모양을 따로 둔다.
    let shown = pieces(groups, now, 'bar', lang, barWidths[0], graphic)
    // 게이지만 그리는 모양은 칸 수에 맞춰 게이지 길이를 8 → 6 → 5 → 4 → 3칸(앱의 그림 게이지는 6 → 5 → 4칸)으로 줄여서라도 게이지를 유지한다
    // (창 폭이 84칸쯤으로 좁게 알려지는 경우에도 Claude/Codex 두 줄이 게이지와 함께 들어가게).
    if (width(shown) > room) {
      for (const bw of barWidths) {
        const tryShown = pieces(groups, now, 'barshort', lang, bw, graphic)
        shown = tryShown
        if (width(tryShown) <= room) break
      }
    }
    if (width(shown) > room) shown = pieces(groups, now, 'text', lang)
    if (width(shown) > room) shown = pieces(groups, now, 'compact', lang)

    // 테두리 없이 왼쪽 여백만 준다. 한 줄 고정이라 더 좁아지면 끝이 …으로 줄어든다.
    const toggle = () => {
      const other: Lang = lang === 'ko' ? 'en' : 'ko'
      void update($, langChoice, () => other)
      void $.store.set(STORE_KEY, other)
    }

    const span = (p: Piece, key: string) => {
      // 5시간 / 7일 사이 구분선은 튀지 않게 테마의 가장 옅은 회색(subtle)에 한 번 더 흐리게 한다.
      if (p.kind === 'sep') return <Text key={key} color="subtle" dimColor>{p.text}</Text>
      // 게이지의 빈 칸: 배경처럼 보이도록 가장 옅은 회색에 한 번 더 흐리게
      if (p.kind === 'track') return <Text key={key} color="subtle" dimColor>{p.text}</Text>
      if (p.kind === 'icon') return <Text key={key} bold color={p.tint}>{p.text}</Text>
      if (p.kind === 'label') return <Text key={key} bold>{p.text}</Text>
      if (p.kind === 'value') return <Text key={key} color={color(p.percent ?? 0)}>{p.text}</Text>
      return <Text key={key} dimColor>{p.text}</Text>
    }

    // 그림 게이지가 끼면 글자를 게이지 앞뒤로 나눠 한 줄에 나란히 놓는다. 나뉜 글자의 양 끝 공백은 칸 간격(columnGap)이 대신한다.
    const row = () => {
      if (!Svg || !shown.some(p => p.kind === 'gauge')) {
        return (
          <Text wrap="truncate-end" maxLines={1}>
            {shown.map((p, i) => span(p, String(i)))}
          </Text>
        )
      }
      const parts: (Piece[] | Piece)[] = [[]]
      for (const p of shown) {
        if (p.kind === 'gauge') parts.push(p, [])
        else (parts[parts.length - 1] as Piece[]).push(p)
      }
      return (
        <Box flexDirection="row" alignItems="center" columnGap={1}>
          {parts.map((part, i) => {
            if (!Array.isArray(part)) {
              const px = part.text.length * GAUGE_CELL_PX
              const percent = part.percent ?? 0
              return (
                <Svg key={`g${i}`} source={gaugeSvg(percent, px)} alt={`${Math.round(percent)}%`} width={px} height={GAUGE_HEIGHT_PX} />
              )
            }
            const trimmed = part.map((p, j) => {
              let text = p.text
              if (j === 0) text = text.trimStart()
              if (j === part.length - 1) text = text.trimEnd()
              return { ...p, text }
            }).filter(p => p.text !== '')
            return (
              <Text key={`t${i}`} wrap="truncate-end" maxLines={1}>
                {trimmed.map((p, j) => span(p, String(j)))}
              </Text>
            )
          })}
        </Box>
      )
    }

    return (
      <Box paddingLeft={LEFT_PADDING} flexGrow={1} alignItems="center">
        <Box flexGrow={1} flexShrink={1}>
          {row()}
        </Box>
        {/* 토글 버튼 하나: 지금 언어(KO / EN)를 보여 주고, 누르면 다른 쪽으로 바뀌며 기억한다. */}
        <Button key="lang-toggle" plain dimColor onPress={toggle}>{lang === 'ko' ? 'KO' : 'EN'}</Button>
      </Box>
    )
  })
}
