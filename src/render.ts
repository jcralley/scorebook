// Presentation layer: pure DOM rendering from AppState. No event handlers, no engine
// calls that mutate, no persistence. Imports only ./types and read-only helpers from
// ./game-engine. app.ts wires all interaction via event delegation.

import type {
  AppState,
  AtBat,
  GameState,
  HalfInning,
  RunnerEditContext,
  RunnerOutcome,
} from './types'
import {
  RESULTS,
  findHalfInning,
  computeBattingLine,
  computeInningStats,
  computeLineScore,
  totalOuts,
} from './game-engine'

const $ = <T extends Element = HTMLElement>(sel: string): T | null =>
  document.querySelector<T>(sel)

function esc(s: unknown): string {
  return (s == null ? '' : String(s)).replace(
    /[&<>"]/g,
    (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m] as string,
  )
}

function teamLabel(gs: GameState, side: 'away' | 'home'): string {
  return gs[side].name || (side === 'away' ? 'Away' : 'Home')
}

function battingSide(gs: GameState): 'away' | 'home' {
  return gs.currentHalf === 'top' ? 'away' : 'home'
}

function teamRuns(gs: GameState, side: 'away' | 'home'): number {
  return computeLineScore(gs, side).reduce((a, b) => a + b, 0)
}

function atBatAt(
  gs: GameState,
  side: 'away' | 'home',
  pi: number,
  inn: number,
): AtBat | undefined {
  return findHalfInning(gs.innings, side, inn)?.atBats[pi]
}

function abClasses(ab: AtBat | undefined): string {
  if (!ab) return ''
  const R = RESULTS[ab.intent.result]
  if (!R) return 'reached'
  let cl = 'reached'
  if (R.k === 'out' && !ab.derived.run) cl += ' is-out'
  if (ab.derived.run) cl += ' scored'
  return cl
}

// Diamond corners on a 34-unit box: home=bottom, 1st=right, 2nd=top, 3rd=left.
function basePathSVG(base: number): string {
  const H = '17,32'
  const F = '32,17'
  const S = '17,2'
  const T = '2,17'
  const legs = [H + ' ' + F, F + ' ' + S, S + ' ' + T, T + ' ' + H]
  let svg = `<svg class="dia" viewBox="0 0 34 34">`
  legs.forEach((pts, i) => {
    const run = i + 1 <= base ? ' run' : ''
    svg += `<polyline class="leg${run}" points="${pts}"/>`
  })
  const corners: [string, string][] = [
    ['first', F],
    ['second', S],
    ['third', T],
  ]
  corners.forEach(([cls, pt], i) => {
    const [x, y] = pt.split(',')
    const reached = i + 1 <= base ? ' run' : ''
    svg += `<circle class="base ${cls}${reached}" cx="${x}" cy="${y}" r="2.6"/>`
  })
  const scored = base >= 4 ? ' run home' : ' home'
  svg += `<circle class="base${scored}" cx="17" cy="32" r="2.6"/>`
  svg += `</svg>`
  return svg
}

// ── Top-level render ──────────────────────────────────────────────────────────

export function render(state: AppState): void {
  renderModals(state)
  const gs = state.gameState
  if (!gs) return

  renderScoreboard(gs)

  const title = $('#matchTitle')
  if (title) title.textContent = teamLabel(gs, 'away') + ' at ' + teamLabel(gs, 'home')
  const meta = $('#matchMeta')
  if (meta) {
    meta.textContent = gs.date
      ? new Date(gs.date).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : ''
  }
  const pill = $('#innPill')
  if (pill)
    pill.textContent = 'Inning ' + gs.currentInning + ' ' + (gs.currentHalf === 'top' ? '▲ Top' : '▼ Bot')

  const tabAway = $('#tabAway')
  const tabHome = $('#tabHome')
  if (tabAway) {
    tabAway.classList.toggle('on', state.view === 'away')
    tabAway.textContent = teamLabel(gs, 'away') + ' — Batting'
  }
  if (tabHome) {
    tabHome.classList.toggle('on', state.view === 'home')
    tabHome.textContent = teamLabel(gs, 'home') + ' — Batting'
  }

  renderGrid(state, gs)
  renderBatStats(gs, state.view)
  renderInningStats(gs, state.view)
  renderLineScore(gs)
  // NOTE: persistRecord is NEVER called here — it is dispatch's responsibility.
}

function renderScoreboard(gs: GameState): void {
  const sb = $('#scoreboard')
  if (!sb) return
  const ar = teamRuns(gs, 'away')
  const hr = teamRuns(gs, 'home')
  const half = findHalfInning(gs.innings, battingSide(gs), gs.currentInning)
  const outs = half ? totalOuts(half) : 0
  const dots = [0, 1, 2]
    .map(
      (i) =>
        `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;margin:0 1px;border:1px solid #b8a173;background:${
          i < outs ? '#ffd24a' : 'transparent'
        }"></span>`,
    )
    .join('')
  sb.innerHTML = `
    <div class="sbteam ${gs.currentHalf === 'top' ? 'active' : ''}">
      <span class="nm">${esc(teamLabel(gs, 'away'))}</span><span class="rns">${ar}</span>
    </div>
    <div class="sbmid">
      <span class="inn">Inning</span>
      <span class="ar">${gs.currentHalf === 'top' ? '▲' : '▼'} ${gs.currentInning}</span>
      <span class="cnt">${gs.currentHalf === 'top' ? 'TOP' : 'BOTTOM'}</span>
      <span style="margin-top:3px" title="${outs} out${outs === 1 ? '' : 's'}">${dots}</span>
    </div>
    <div class="sbteam ${gs.currentHalf === 'bot' ? 'active' : ''}">
      <span class="rns">${hr}</span><span class="nm">${esc(teamLabel(gs, 'home'))}</span>
    </div>`
}

function renderGrid(state: AppState, gs: GameState): void {
  const side = state.view
  const team = gs[side]
  const t = $('#cardTable')
  if (!t) return
  const innings = gs.rules.innings

  let html = '<thead><tr>'
  html += '<th class="col-pos">#</th><th class="col-name">Batter</th>'
  for (let i = 1; i <= innings; i++) html += `<th class="inning">${i}</th>`
  html +=
    '<th class="col-tot">AB</th><th class="col-tot">H</th><th class="col-tot">R</th><th class="col-tot">RBI</th>'
  html += '</tr></thead><tbody>'

  team.battingOrder.forEach((pl, pi) => {
    const bl = computeBattingLine(gs, side, pi)
    html += `<tr class="playerRow" data-pi="${pi}">`
    html += `<td class="namecell" style="width:34px">
      <input class="num" data-f="num" data-pi="${pi}" value="${esc(pl.player.num)}" placeholder="#" inputmode="numeric"></td>`
    html += `<td class="namecell">
      <div class="row2">
        <input data-f="name" data-pi="${pi}" value="${esc(pl.player.name)}" placeholder="Player ${pi + 1}">
        <input class="pos" data-f="pos" data-pi="${pi}" value="${esc(pl.defensivePos ?? '')}" placeholder="POS">
      </div></td>`
    for (let inn = 1; inn <= innings; inn++) {
      const ab = atBatAt(gs, side, pi, inn)
      const base = ab ? ab.derived.batterFinalBase || 0 : 0
      const label = ab ? esc(RESULTS[ab.intent.result]?.l ?? ab.intent.result) : ''
      html += `<td class="inning" style="padding:0"><div class="ab ${abClasses(ab)}" data-pi="${pi}" data-inn="${inn}">
        ${basePathSVG(base)}
        <div class="center-mark">${label}</div>
        ${ab && ab.derived.rbi ? `<span class="rbi">${ab.derived.rbi}rbi</span>` : ''}
        ${ab && ab.derived.run ? `<span class="rbi" style="left:2px;right:auto;color:var(--accent-ink)">●</span>` : ''}
      </div></td>`
    }
    html += `<td class="tot">${bl.ab}</td><td class="tot">${bl.h}</td><td class="tot">${bl.r}</td><td class="tot">${bl.rbi}</td>`
    html += '</tr>'
  })

  html += '<tr class="totalsRow"><td></td><td class="lbl">Runs / inning</td>'
  let totalH = 0
  for (let inn = 1; inn <= innings; inn++) {
    const st = computeInningStats(gs, side, inn)
    totalH += st.hits
    html += `<td title="${st.hits} hits">${st.runs}${
      st.hits ? `<span style="color:var(--ink-soft);font-weight:400">·${st.hits}h</span>` : ''
    }</td>`
  }
  const tot = teamRuns(gs, side)
  html += `<td colspan="4" style="font-size:.8rem">${tot} R · ${totalH} H</td>`
  html += '</tr></tbody>'
  t.innerHTML = html

  const batTitle = $('#batTitle')
  if (batTitle) batTitle.textContent = 'Batting — ' + teamLabel(gs, side)
}

function renderBatStats(gs: GameState, side: 'away' | 'home'): void {
  const el = $('#batStats')
  if (!el) return
  const team = gs[side]
  let html =
    "<thead><tr><th>#</th><th class='nm' style='text-align:left'>Batter</th><th>POS</th><th>AB</th><th>H</th><th>R</th><th>RBI</th><th>BB</th><th>K</th><th>AVG*</th></tr></thead><tbody>"
  team.battingOrder.forEach((pl, pi) => {
    const b = computeBattingLine(gs, side, pi)
    if (!pl.player.name && b.ab === 0 && b.bb === 0) return
    const avg = b.ab ? b.avg : '—'
    html += `<tr><td>${esc(pl.player.num)}</td><td class="nm">${esc(pl.player.name || 'Player ' + (pi + 1))}</td>
      <td>${esc(pl.defensivePos ?? '')}</td><td>${b.ab}</td><td>${b.h}</td><td>${b.r}</td><td>${b.rbi}</td>
      <td>${b.bb}</td><td>${b.k}</td><td>${avg}</td></tr>`
  })
  html += '</tbody>'
  el.innerHTML = html
}

function renderInningStats(gs: GameState, side: 'away' | 'home'): void {
  const el = $('#innStats')
  if (!el) return
  const innings = gs.rules.innings
  const rows: [string, (s: typeof side, i: number) => number][] = [
    ['R', (s, i) => computeInningStats(gs, s, i).runs],
    ['H', (s, i) => computeInningStats(gs, s, i).hits],
    ['BB', (s, i) => computeInningStats(gs, s, i).walks],
    ['E', (s, i) => computeInningStats(gs, s, i).errors],
    ['LOB', (s, i) => computeInningStats(gs, s, i).lob],
  ]
  let html = "<thead><tr><th class='nm' style='text-align:left'>Stat</th>"
  for (let i = 1; i <= innings; i++) html += `<th class="inn">${i}</th>`
  html += "<th class='stat-sep'>Tot</th></tr></thead><tbody>"
  rows.forEach(([lbl, fn]) => {
    let tot = 0
    html += `<tr><td class="nm">${lbl}</td>`
    for (let i = 1; i <= innings; i++) {
      const v = fn(side, i)
      tot += v
      html += `<td class="inn">${v || ''}</td>`
    }
    html += `<td class="stat-sep">${tot || ''}</td></tr>`
  })
  html += '</tbody>'
  el.innerHTML = html
  const title = $('#innStatsTitle')
  if (title) title.textContent = 'Per Inning — ' + teamLabel(gs, side)
}

function renderLineScore(gs: GameState): void {
  const el = $('#lineScore')
  if (!el) return
  const innings = gs.rules.innings
  let html = "<thead><tr><th class='nm' style='text-align:left'>Team</th>"
  for (let i = 1; i <= innings; i++) html += `<th class="inn">${i}</th>`
  html += "<th class='stat-sep'>R</th><th class='inn'>H</th><th class='inn'>E</th></tr></thead><tbody>"
  for (const side of ['away', 'home'] as const) {
    let H = 0
    let E = 0
    html += `<tr><td class="nm">${esc(teamLabel(gs, side))}</td>`
    for (let i = 1; i <= innings; i++) {
      const st = computeInningStats(gs, side, i)
      H += st.hits
      E += st.errors
      html += `<td class="inn">${st.runs}</td>`
    }
    html += `<td class="stat-sep"><b>${teamRuns(gs, side)}</b></td><td class='inn'>${H}</td><td class='inn'>${E}</td></tr>`
  }
  html += '</tbody>'
  el.innerHTML = html
}

// ── Modals ────────────────────────────────────────────────────────────────────

function toggleScrim(id: string, open: boolean): void {
  const el = $(id)
  if (el) el.classList.toggle('open', open)
}

function renderModals(state: AppState): void {
  const modal = state.ui.activeModal
  toggleScrim('#abScrim', modal === 'atbat')
  toggleScrim('#runScrim', modal === 'runners')
  toggleScrim('#rosterScrim', modal === 'roster')
  toggleScrim('#gamesScrim', modal === 'games')

  if (modal === 'atbat') renderAtBatModal(state)
  if (modal === 'runners') renderRunnerModal(state)
  if (modal === 'roster') renderRosterModal(state)
  if (modal === 'games') renderGamesModal(state)
}

const OPT_GROUPS = {
  hit: ['1B', '2B', '3B', 'HR'] as const,
  out: ['K', 'Kc', 'GO', 'FO', 'LO', 'PO', 'FC', 'DP', 'TP', 'SF', 'SH'] as const,
  on: ['BB', 'HBP', 'E'] as const,
}

function renderAtBatModal(state: AppState): void {
  const ctx = state.ui.atBatCtx
  const gs = state.gameState
  if (!ctx || !gs) return
  const pl = gs[ctx.side].battingOrder[ctx.playerIndex]
  const who = $('#abWho')
  if (who && pl) {
    who.innerHTML =
      esc(pl.player.name || 'Player ' + (ctx.playerIndex + 1)) +
      `<small>${esc(pl.player.num ? '#' + pl.player.num + ' · ' : '')}${esc(
        pl.defensivePos ?? '',
      )} · Inning ${ctx.inning}</small>`
  }

  fillOpt('#optHits', OPT_GROUPS.hit, 'hit', ctx.result)
  fillOpt('#optOuts', OPT_GROUPS.out, 'out', ctx.result)
  fillOpt('#optOther', OPT_GROUPS.on, '', ctx.result)

  $('#segBase')
    ?.querySelectorAll('button')
    .forEach((b) => {
      b.classList.toggle('on', Number((b as HTMLElement).dataset.b) === ctx.endBase)
    })
  $('#segRbi')
    ?.querySelectorAll('button')
    .forEach((b) => {
      b.classList.toggle('on', Number((b as HTMLElement).dataset.r) === ctx.rbi)
    })
}

function fillOpt(
  sel: string,
  codes: readonly string[],
  cls: string,
  selected: string | null,
): void {
  const box = $(sel)
  if (!box) return
  box.innerHTML = codes
    .map((code) => {
      const R = RESULTS[code as keyof typeof RESULTS]
      const on = selected === code ? ' sel' : ''
      return `<button class="opt ${cls}${on}" data-code="${code}">${esc(R.l)}<small>${esc(R.t)}</small></button>`
    })
    .join('')
}

function renderRunnerModal(state: AppState): void {
  const ctx = state.ui.runnerCtx
  const gs = state.gameState
  if (!ctx || !gs) return
  const abCtx = state.ui.atBatCtx
  const sub = $('#runSub')
  if (sub && abCtx) {
    const pl = gs[abCtx.side].battingOrder[abCtx.playerIndex]
    const R = abCtx.result ? RESULTS[abCtx.result] : null
    sub.textContent = `${pl?.player.name || 'Batter'} · ${R?.t ?? ''} · Inning ${abCtx.inning}`
  }

  const body = $('#runBody')
  if (!body) return
  const baseName: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: 'home' }
  let html = ''
  ctx.plan.ambiguous.forEach((q, qi) => {
    const answer = ctx.answers.find((a) => a.startBase === q.runnerStartBase)
    const chosen = answer ?? q.defaultOption.outcome
    html += `<div style="margin-bottom:1rem">
      <div class="grp-label">Runner on ${baseName[q.runnerStartBase]} — ${esc(q.runnerLabel)}</div>
      <div style="display:flex;flex-wrap:wrap;gap:.4rem">`
    q.options.forEach((o, oi) => {
      const sel = o.outcome.endBase === chosen.endBase ? ' sel' : ''
      const kind = o.outcome.endBase === 0 ? ' out' : o.outcome.endBase === 4 ? ' hit' : ''
      html += `<button class="opt${kind}${sel}" style="flex:0 0 auto;min-width:4.5rem" data-qi="${qi}" data-oi="${oi}">${esc(
        o.label,
      )}</button>`
    })
    html += `</div></div>`
  })
  if (ctx.plan.extraOuts > 0) {
    const need = ctx.plan.extraOuts
    const got = effectiveAnswers(ctx).filter((a) => a.endBase === 0).length
    html += `<div style="font-size:.72rem;color:var(--ink-soft);margin-top:.3rem">${
      need === 2 ? 'Triple' : 'Double'
    } play: ${got} of ${need} extra out${need > 1 ? 's' : ''} marked (plus the batter).</div>`
  }
  body.innerHTML = html
}

// The current answer for every ambiguous question (explicit answer or its default).
export function effectiveAnswers(ctx: RunnerEditContext): RunnerOutcome[] {
  return ctx.plan.ambiguous.map((q) => {
    const a = ctx.answers.find((x) => x.startBase === q.runnerStartBase)
    return a ?? q.defaultOption.outcome
  })
}

function renderRosterModal(state: AppState): void {
  const gs = state.gameState
  if (!gs) return
  const side = state.ui.rosterSide
  const team = gs[side]
  $('#rtabAway')?.classList.toggle('on', side === 'away')
  $('#rtabHome')?.classList.toggle('on', side === 'home')
  const nameInput = $<HTMLInputElement>('#teamNameInput')
  if (nameInput) nameInput.value = team.name || ''
  const list = $('#rosterList')
  if (!list) return
  list.innerHTML = team.battingOrder
    .map(
      (pl, i) => `<div class="rosterRow">
      <span class="ord">${i + 1}</span>
      <input class="ri-num" data-slot="${i}" data-f="num" placeholder="#" inputmode="numeric" value="${esc(pl.player.num)}">
      <input class="ri-name" data-slot="${i}" data-f="name" placeholder="Name" value="${esc(pl.player.name)}">
      <input class="ri-pos" data-slot="${i}" data-f="pos" placeholder="POS" value="${esc(pl.defensivePos ?? '')}">
    </div>`,
    )
    .join('')
}

function renderGamesModal(state: AppState): void {
  const list = $('#gamesList')
  if (!list) return
  const ix = state.savedGamesIndex
  const currentId = state.record?.id
  if (!ix.length) {
    list.innerHTML =
      '<div class="empty">No saved games yet. Score a play and it saves here automatically.</div>'
    return
  }
  list.innerHTML = ix
    .map((g) => {
      const d = g.date
        ? new Date(g.date).toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : ''
      return `<div class="gameItem">
        <div class="gi-main"><b>${esc(g.awayName)} at ${esc(g.homeName)}</b>
          <small>${d} · ${esc(g.score || '0-0')}${g.id === currentId ? ' · current' : ''}</small></div>
        <button class="btn mini" data-action="open" data-id="${esc(g.id)}">Open</button>
        <button class="btn mini" data-action="del" data-id="${esc(g.id)}">🗑</button>
      </div>`
    })
    .join('')
}

// Build the empty half-inning used when planning runners for the first at-bat of an inning.
export function emptyHalfInning(
  gs: GameState,
  side: 'away' | 'home',
  inning: number,
): HalfInning {
  return {
    side,
    inning,
    lineupAtStart: gs[side],
    atBats: {},
    betweenPitchEvents: [],
  }
}
