// Application controller: owns AppState, the dispatch loop, and all DOM event wiring
// (via delegation on stable containers). This is the only module that mutates app state.

import type {
  AppState,
  AtBatEditContext,
  AtBatIntent,
  BatterResultCode,
  BattingSlot,
  GameEvent,
  GameRecord,
  RunnerOutcome,
} from './types'
import { RESULTS, replayEvents, findHalfInning, planRunnerPrompts, totalOuts } from './game-engine'
import { newGameRecord } from './game-data'
import {
  loadGamesIndex,
  loadRecord,
  persistRecord,
  deleteRecord,
  exportRecord,
  importRecord,
} from './storage'
import { render, emptyHalfInning, effectiveAnswers } from './render'

// ── State ─────────────────────────────────────────────────────────────────────

let state: AppState = {
  record: null,
  gameState: null,
  view: 'away',
  savedGamesIndex: [],
  ui: { activeModal: null, atBatCtx: null, runnerCtx: null, rosterSide: 'away' },
}

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

// Append a game event, recompute derived state, persist, and re-render.
export function dispatch(event: GameEvent): void {
  if (!state.record) throw new Error('dispatch called with no active game')
  const newEvents = [...state.record.events, event] // never mutate readonly events
  const newRecord: GameRecord = { version: 2, id: state.record.id, events: newEvents }
  persistRecord(newRecord)
  state = {
    ...state,
    record: newRecord,
    gameState: replayEvents(newEvents),
    savedGamesIndex: loadGamesIndex(),
  }
  render(state)
}

// Update ephemeral UI state (modals/view context) without touching the event stream.
function dispatchUI(uiUpdate: Partial<AppState['ui']>): void {
  state = { ...state, ui: { ...state.ui, ...uiUpdate } }
  render(state)
}

function setView(view: 'away' | 'home'): void {
  state = { ...state, view }
  render(state)
}

// ── Game lifecycle ────────────────────────────────────────────────────────────

function startNewGame(awayName: string, homeName: string): void {
  const record = newGameRecord(uid(), new Date().toISOString(), awayName, homeName, {
    dh: false,
    innings: 9,
  })
  persistRecord(record)
  state = {
    ...state,
    record,
    gameState: replayEvents(record.events),
    view: 'away',
    savedGamesIndex: loadGamesIndex(),
    ui: { activeModal: null, atBatCtx: null, runnerCtx: null, rosterSide: 'away' },
  }
  render(state)
}

function loadGameIntoState(record: GameRecord): void {
  persistRecord(record) // write back (no-op for v2; persists a freshly-migrated v1)
  state = {
    ...state,
    record,
    gameState: replayEvents(record.events),
    view: 'away',
    savedGamesIndex: loadGamesIndex(),
    ui: { activeModal: null, atBatCtx: null, runnerCtx: null, rosterSide: 'away' },
  }
  render(state)
}

// ── At-bat workflow ───────────────────────────────────────────────────────────

function openAtBat(side: 'away' | 'home', inning: number, pi: number): void {
  const gs = state.gameState
  if (!gs) return
  const existing = findHalfInning(gs.innings, side, inning)?.atBats[pi]
  const ctx: AtBatEditContext = {
    side,
    inning,
    playerIndex: pi,
    result: existing?.intent.result ?? null,
    hitBases: existing?.intent.hitBases ?? null,
    endBase: existing?.intent.endBase ?? (existing ? existing.derived.batterFinalBase : null),
    rbi: existing?.intent.rbiOverride ?? (existing ? existing.derived.rbi : 0),
  }
  dispatchUI({ activeModal: 'atbat', atBatCtx: ctx })
}

function onResultSelected(code: BatterResultCode): void {
  const ctx = state.ui.atBatCtx
  if (!ctx) return
  const R = RESULTS[code]
  const endBase = (code === 'HR' || code === 'IPHR' ? 4 : R.base) as 0 | 1 | 2 | 3 | 4
  dispatchUI({ atBatCtx: { ...ctx, result: code, endBase } })
}

function buildIntent(ctx: AtBatEditContext, runnerOutcomes: RunnerOutcome[]): AtBatIntent {
  const intent: AtBatIntent = { result: ctx.result as BatterResultCode }
  if (ctx.hitBases !== null) intent.hitBases = ctx.hitBases
  if (ctx.endBase !== null) intent.endBase = ctx.endBase
  if (ctx.rbi) intent.rbiOverride = ctx.rbi
  if (runnerOutcomes.length) intent.runnerOutcomes = runnerOutcomes
  return intent
}

function commitAtBat(
  side: 'away' | 'home',
  inning: number,
  pi: number,
  intent: AtBatIntent,
): void {
  dispatch({ type: 'AT_BAT_RECORDED', side, inning, playerIndex: pi, intent })
  dispatchUI({ activeModal: null, atBatCtx: null, runnerCtx: null })
  const flipped = maybeAdvanceHalfInning(side, inning)
  toast(flipped ? '3 outs — side retired' : 'Saved')
}

function onAtBatSave(): void {
  const ctx = state.ui.atBatCtx
  const gs = state.gameState
  if (!ctx || !gs) return
  if (!ctx.result) {
    dispatchUI({ activeModal: null, atBatCtx: null })
    return
  }
  const half =
    findHalfInning(gs.innings, ctx.side, ctx.inning) ?? emptyHalfInning(gs, ctx.side, ctx.inning)
  const plan = planRunnerPrompts(half, ctx.playerIndex, ctx.result)
  if (plan.ambiguous.length === 0) {
    commitAtBat(ctx.side, ctx.inning, ctx.playerIndex, buildIntent(ctx, plan.forced))
  } else {
    dispatchUI({ activeModal: 'runners', runnerCtx: { plan, answers: [], currentQuestionIndex: 0 } })
  }
}

function onAtBatClear(): void {
  const ctx = state.ui.atBatCtx
  const gs = state.gameState
  if (!ctx || !gs) return
  const existing = findHalfInning(gs.innings, ctx.side, ctx.inning)?.atBats[ctx.playerIndex]
  if (existing) {
    dispatch({
      type: 'AT_BAT_CLEARED',
      side: ctx.side,
      inning: ctx.inning,
      playerIndex: ctx.playerIndex,
    })
  }
  dispatchUI({ activeModal: null, atBatCtx: null })
  toast('Box cleared')
}

function onRunnerAnswer(qi: number, oi: number): void {
  const ctx = state.ui.runnerCtx
  if (!ctx) return
  const q = ctx.plan.ambiguous[qi]
  if (!q) return
  const opt = q.options[oi]
  if (!opt) return
  const answers = ctx.answers.filter((a) => a.startBase !== q.runnerStartBase)
  answers.push(opt.outcome)
  dispatchUI({ runnerCtx: { ...ctx, answers } })
}

function onRunnerDone(): void {
  const rctx = state.ui.runnerCtx
  const actx = state.ui.atBatCtx
  if (!rctx || !actx) return
  const runnerOutcomes = [...rctx.plan.forced, ...effectiveAnswers(rctx)]
  commitAtBat(actx.side, actx.inning, actx.playerIndex, buildIntent(actx, runnerOutcomes))
}

// If the just-recorded play is in the live half-inning and it now has 3 outs, advance
// to the next half-inning and flip the visible scorecard. Returns true if a flip happened.
function maybeAdvanceHalfInning(side: 'away' | 'home', inning: number): boolean {
  const gs = state.gameState
  if (!gs) return false
  const battingSide = gs.currentHalf === 'top' ? 'away' : 'home'
  if (side !== battingSide || inning !== gs.currentInning) return false
  const half = findHalfInning(gs.innings, side, inning)
  if (!half || totalOuts(half) < 3) return false
  let nextInning = gs.currentInning
  let nextHalf: 'top' | 'bot'
  if (gs.currentHalf === 'top') {
    nextHalf = 'bot'
  } else {
    nextHalf = 'top'
    nextInning = Math.min(gs.rules.innings, gs.currentInning + 1)
  }
  dispatch({ type: 'INNING_CHANGED', inning: nextInning, half: nextHalf })
  setView(nextHalf === 'top' ? 'away' : 'home')
  return true
}

// ── Roster ────────────────────────────────────────────────────────────────────

function rosterSet(
  side: 'away' | 'home',
  slot: number,
  field: 'num' | 'name' | 'pos',
  value: string,
): void {
  const gs = state.gameState
  if (!gs) return
  const cur: BattingSlot = gs[side].battingOrder[slot] ?? {
    player: { num: '', name: '' },
    defensivePos: null,
  }
  let entry: BattingSlot
  if (field === 'num') entry = { player: { num: value, name: cur.player.name }, defensivePos: cur.defensivePos }
  else if (field === 'name') entry = { player: { num: cur.player.num, name: value }, defensivePos: cur.defensivePos }
  else entry = { player: { ...cur.player }, defensivePos: value === '' ? null : value }
  dispatch({ type: 'BATTING_SLOT_SET', side, slot, entry })
}

// ── Games modal ───────────────────────────────────────────────────────────────

function openGames(): void {
  state = { ...state, savedGamesIndex: loadGamesIndex() }
  dispatchUI({ activeModal: 'games' })
}

let armedDeleteId: string | null = null
let armTimer: ReturnType<typeof setTimeout> | null = null

function onGameDelete(id: string, btn: HTMLElement): void {
  if (armedDeleteId !== id) {
    armedDeleteId = id
    btn.textContent = 'Delete?'
    btn.style.background = 'var(--accent)'
    btn.style.color = '#fff'
    if (armTimer) clearTimeout(armTimer)
    armTimer = setTimeout(() => {
      armedDeleteId = null
      btn.textContent = '🗑'
      btn.style.background = ''
      btn.style.color = ''
    }, 3000)
    return
  }
  if (armTimer) clearTimeout(armTimer)
  armedDeleteId = null
  const wasCurrent = state.record?.id === id
  deleteRecord(id)
  if (wasCurrent) {
    const remaining = loadGamesIndex()
    const next = remaining[0] ? loadRecord(remaining[0].id) : null
    if (next) {
      loadGameIntoState(next)
    } else {
      startNewGame('', '')
    }
  }
  state = { ...state, savedGamesIndex: loadGamesIndex() }
  render(state)
  toast('Game deleted')
}

function onExport(): void {
  if (!state.record || !state.gameState) return
  const blob = new Blob([exportRecord(state.record)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  const away = state.gameState.away.name || 'Away'
  const home = state.gameState.home.name || 'Home'
  a.download = `scorebook_${away}_at_${home}.json`.replace(/\s+/g, '-')
  a.click()
  toast('Exported')
}

function onImportFile(file: File): void {
  const reader = new FileReader()
  reader.onload = () => {
    try {
      const record = importRecord(String(reader.result))
      const withId: GameRecord =
        record.id && record.id.length > 0 ? record : { ...record, id: uid() }
      loadGameIntoState(withId)
      toast('Imported')
    } catch {
      toast('Invalid file')
    }
  }
  reader.readAsText(file)
}

// ── Inning control ────────────────────────────────────────────────────────────

function advanceInningManually(): void {
  const gs = state.gameState
  if (!gs) return
  let inning = gs.currentInning
  let half: 'top' | 'bot'
  if (gs.currentHalf === 'top') {
    half = 'bot'
  } else {
    half = 'top'
    inning = Math.min(gs.rules.innings, gs.currentInning + 1)
  }
  dispatch({ type: 'INNING_CHANGED', inning, half })
}

// ── Toast ─────────────────────────────────────────────────────────────────────

let toastTimer: ReturnType<typeof setTimeout> | null = null
function toast(msg: string): void {
  const t = document.querySelector<HTMLElement>('#toast')
  if (!t) return
  t.textContent = msg
  t.classList.add('show')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600)
}

// ── Event wiring (delegation on stable containers) ────────────────────────────

function $(sel: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(sel)
}

function closeAllModals(): void {
  dispatchUI({ activeModal: null, atBatCtx: null, runnerCtx: null })
}

function wireEventHandlers(): void {
  // App chrome
  $('#btnRoster')?.addEventListener('click', () => dispatchUI({ activeModal: 'roster', rosterSide: state.view }))
  $('#btnGames')?.addEventListener('click', openGames)
  $('#btnNew')?.addEventListener('click', () => startNewGame('', ''))
  $('#innPill')?.addEventListener('click', advanceInningManually)
  $('#tabAway')?.addEventListener('click', () => setView('away'))
  $('#tabHome')?.addEventListener('click', () => setView('home'))

  // Grid: cell clicks and inline roster inputs (delegated on the persistent table).
  const card = $('#cardTable')
  card?.addEventListener('click', (e) => {
    const cell = (e.target as Element).closest('.ab') as HTMLElement | null
    if (!cell) return
    openAtBat(state.view, Number(cell.dataset.inn), Number(cell.dataset.pi))
  })
  card?.addEventListener('change', (e) => {
    const inp = (e.target as Element).closest('input[data-f]') as HTMLInputElement | null
    if (!inp) return
    rosterSet(state.view, Number(inp.dataset.pi), inp.dataset.f as 'num' | 'name' | 'pos', inp.value)
  })

  // At-bat modal
  ;['#optHits', '#optOuts', '#optOther'].forEach((sel) => {
    $(sel)?.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest('button[data-code]') as HTMLElement | null
      if (btn) onResultSelected(btn.dataset.code as BatterResultCode)
    })
  })
  $('#segBase')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest('button') as HTMLElement | null
    if (!btn || btn.dataset.b === undefined) return
    const ctx = state.ui.atBatCtx
    if (ctx) dispatchUI({ atBatCtx: { ...ctx, endBase: Number(btn.dataset.b) as 0 | 1 | 2 | 3 | 4 } })
  })
  $('#segRbi')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest('button') as HTMLElement | null
    if (!btn || btn.dataset.r === undefined) return
    const ctx = state.ui.atBatCtx
    if (ctx) dispatchUI({ atBatCtx: { ...ctx, rbi: Number(btn.dataset.r) } })
  })
  $('#abSave')?.addEventListener('click', onAtBatSave)
  $('#abClear')?.addEventListener('click', onAtBatClear)
  $('#abClose')?.addEventListener('click', closeAllModals)

  // Runner modal
  $('#runBody')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest('button[data-qi]') as HTMLElement | null
    if (btn) onRunnerAnswer(Number(btn.dataset.qi), Number(btn.dataset.oi))
  })
  $('#runDone')?.addEventListener('click', onRunnerDone)
  $('#runBack')?.addEventListener('click', () => dispatchUI({ activeModal: 'atbat', runnerCtx: null }))
  $('#runClose')?.addEventListener('click', closeAllModals)

  // Roster modal
  $('#rtabAway')?.addEventListener('click', () => dispatchUI({ rosterSide: 'away' }))
  $('#rtabHome')?.addEventListener('click', () => dispatchUI({ rosterSide: 'home' }))
  $('#teamNameInput')?.addEventListener('change', (e) => {
    dispatch({ type: 'TEAM_RENAMED', side: state.ui.rosterSide, name: (e.target as HTMLInputElement).value })
  })
  $('#addPlayer')?.addEventListener('click', () => {
    const gs = state.gameState
    if (!gs) return
    dispatch({
      type: 'BATTING_SLOT_SET',
      side: state.ui.rosterSide,
      slot: gs[state.ui.rosterSide].battingOrder.length,
      entry: { player: { num: '', name: '' }, defensivePos: null },
    })
  })
  $('#rosterList')?.addEventListener('change', (e) => {
    const inp = (e.target as Element).closest('input[data-slot]') as HTMLInputElement | null
    if (!inp) return
    rosterSet(
      state.ui.rosterSide,
      Number(inp.dataset.slot),
      inp.dataset.f as 'num' | 'name' | 'pos',
      inp.value,
    )
  })
  $('#rosterClose')?.addEventListener('click', () => dispatchUI({ activeModal: null }))
  $('#rosterSave')?.addEventListener('click', () => {
    dispatchUI({ activeModal: null })
    toast('Lineups saved')
  })

  // Games modal
  $('#gamesList')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest('button[data-action]') as HTMLElement | null
    if (!btn) return
    const id = btn.dataset.id ?? ''
    if (btn.dataset.action === 'open') {
      const rec = loadRecord(id)
      if (rec) {
        loadGameIntoState(rec)
        toast('Game loaded')
      }
    } else if (btn.dataset.action === 'del') {
      onGameDelete(id, btn)
    }
  })
  $('#gamesClose')?.addEventListener('click', () => dispatchUI({ activeModal: null }))
  $('#exportGame')?.addEventListener('click', onExport)
  $('#importGame')?.addEventListener('click', () => $('#importFile')?.click())
  $('#importFile')?.addEventListener('change', (e) => {
    const file = (e.target as HTMLInputElement).files?.[0]
    if (file) onImportFile(file)
  })

  // Close a modal by clicking its scrim backdrop.
  document.querySelectorAll('.scrim').forEach((s) => {
    s.addEventListener('click', (e) => {
      if (e.target === s) closeAllModals()
    })
  })
}

// ── Boot ──────────────────────────────────────────────────────────────────────

export function initApp(): void {
  state = { ...state, savedGamesIndex: loadGamesIndex() }
  const currentId = localStorage.getItem('sb_current')
  const record = currentId ? loadRecord(currentId) : null
  if (record) {
    persistRecord(record) // write back a freshly-migrated v1 record as v2
    state = {
      ...state,
      record,
      gameState: replayEvents(record.events),
      savedGamesIndex: loadGamesIndex(),
    }
    wireEventHandlers()
    render(state)
  } else {
    wireEventHandlers()
    startNewGame('', '') // always have a usable game on first load
  }
}

document.addEventListener('DOMContentLoaded', initApp)
