import { useEffect, useRef, useState } from 'react'
import { createGame, defaultConfig, groupAt, opposite, passMove, playMove, scorePosition, undoMove } from './go'
import type { Color, GameConfig, GoGame } from './go'
import { createRoom, joinRoom } from './room'
import { packSession, unpackSession } from './protocol'
import type { RoomCallbacks, RoomTransport, TransportStatus } from './room'

export type Phase = 'waiting' | 'playing' | 'scoring' | 'finished'
export interface ChatMessage { id: string; name: string; text: string; system: boolean; time: number }
export interface GameResult { winner: Color | 'draw'; reason: 'resign' | 'time' | 'score'; margin?: number }
export interface Session {
  config: GameConfig
  game: GoGame
  phase: Phase
  hostColor: Color
  players: Record<Color, string>
  clocks: Record<Color, number>
  clockStarted: number | null
  guestConnected: boolean
  chat: ChatMessage[]
  dead: number[]
  confirmations: Color[]
  undoRequested: Color | null
  result: GameResult | null
  revision: number
  resumeAt: number
  scoringVersion: number
}
export type Action =
  | { type: 'play'; x: number; y: number }
  | { type: 'pass' | 'resign' | 'undo' | 'resume' | 'start' | 'restart' }
  | { type: 'confirm'; version: number }
  | { type: 'undo-answer'; accept: boolean }
  | { type: 'dead'; index: number }
  | { type: 'chat'; text: string }
  | { type: 'hello'; name: string }
  | { type: 'config'; config: GameConfig }

type Mode = 'local' | 'host' | 'guest'
const messageId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`
const cleanName = (value: string) => value.trim().slice(0, 16) || '无名棋友'
const systemMessage = (text: string): ChatMessage => ({ id: messageId(), name: '弈间', text, system: true, time: Date.now() })

function initialSession(config = defaultConfig): Session {
  return {
    config: { ...config }, game: createGame(config), phase: 'playing', hostColor: 'black',
    players: { black: '执黑方', white: '执白方' },
    clocks: { black: config.minutes * 60000, white: config.minutes * 60000 },
    clockStarted: config.timed ? Date.now() : null, guestConnected: false,
    chat: [systemMessage('欢迎来到弈间。邀一位棋友，落一子清闲。')],
    dead: [], confirmations: [], undoRequested: null, result: null, revision: 0, resumeAt: 0, scoringVersion: 0,
  }
}

function loadPreferences(): GameConfig {
  try {
    const saved = JSON.parse(localStorage.getItem('yijian-config') || 'null')
    return saved && validConfig(saved) ? saved : defaultConfig
  } catch { return defaultConfig }
}
function validConfig(value: unknown): value is GameConfig {
  if (!value || typeof value !== 'object') return false
  const c = value as GameConfig
  return [9, 13, 19].includes(c.size) && Number.isFinite(c.komi) && c.komi >= -50 && c.komi <= 50 &&
    ['modern', 'classic', 'custom'].includes(c.komiRule) && ['nigiri', 'black', 'white', 'handicap'].includes(c.colorChoice) &&
    Number.isInteger(c.handicap) && c.handicap >= 2 && c.handicap <= 9 &&
    typeof c.timed === 'boolean' && Number.isInteger(c.minutes) && c.minutes >= 1 && c.minutes <= 180
}

export function useMatch() {
  const [session, setSession] = useState<Session>(() => initialSession(loadPreferences()))
  const [mode, setMode] = useState<Mode>('local')
  const [connection, setConnection] = useState<TransportStatus>('disconnected')
  const [roomCode, setRoomCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const [nickname, setNicknameState] = useState(() => {
    try { return localStorage.getItem('yijian-name') || '无名棋友' } catch { return '无名棋友' }
  })
  const [clockOffset, setClockOffset] = useState(0)
  const stateRef = useRef(session)
  const modeRef = useRef(mode)
  const nicknameRef = useRef(nickname)
  const transport = useRef<RoomTransport | null>(null)
  const remotePeer = useRef<string | null>(null)
  const connecting = useRef<AbortController | null>(null)
  const processRef = useRef<(action: unknown, peerId?: string) => void>(() => {})
  const callbacksRef = useRef<RoomCallbacks>({ onMessage: () => {} })
  const lastChat = useRef<Record<string, number>>({})
  stateRef.current = session
  modeRef.current = mode
  nicknameRef.current = nickname

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 4500)
    return () => window.clearTimeout(timer)
  }, [toast])
  useEffect(() => () => { connecting.current?.abort(); transport.current?.close() }, [])

  function store(next: Session, broadcast = true) {
    stateRef.current = next
    setSession(next)
    if (broadcast && modeRef.current === 'host' && next.guestConnected && remotePeer.current) {
      try { transport.current?.sendTo(remotePeer.current, { type: 'snapshot', session: packSession(next), serverNow: Date.now() }) }
      catch { /* A closing peer cannot receive a final snapshot. */ }
    }
  }
  function commit(next: Session) { store({ ...next, revision: stateRef.current.revision + 1 }) }
  function addSystem(next: Session, text: string): Session {
    return { ...next, chat: [...next.chat, systemMessage(text)].slice(-120) }
  }
  function settleClock(current: Session): Session {
    if (!current.config.timed || current.phase !== 'playing' || current.clockStarted === null) return current
    const color = current.game.turn
    const remaining = Math.max(0, current.clocks[color] - Math.max(0, Date.now() - current.clockStarted))
    const next = { ...current, clocks: { ...current.clocks, [color]: remaining }, clockStarted: Date.now() }
    if (remaining <= 0) {
      return addSystem({ ...next, phase: 'finished', clockStarted: null, result: { winner: opposite(color), reason: 'time' }, undoRequested: null }, `${current.players[color]}用时耗尽，对局结束。`)
    }
    return next
  }
  function undoCurrent(current: Session): GoGame {
    const game = undoMove(current.game)
    let consecutivePasses = 0
    for (let index = game.moves.length - 1; index >= current.resumeAt && game.moves[index].pass; index--) consecutivePasses++
    return { ...game, consecutivePasses }
  }
  function fail(text: string, peerId?: string) {
    if (peerId) { try { transport.current?.sendTo(peerId, { type: 'notice', text }) } catch { /* A closed connection cannot receive notices. */ } }
    else setToast(text)
  }

  processRef.current = (raw, peerId) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return
    const action = raw as Action
    if (peerId && peerId !== remotePeer.current) return
    let current = stateRef.current
    const local = modeRef.current === 'local'
    const by = local ? current.game.turn : peerId ? opposite(current.hostColor) : current.hostColor
    if (action.type === 'hello') {
      if (typeof action.name !== 'string' || !peerId) return
      const guestColor = opposite(current.hostColor)
      commit({ ...current, players: { ...current.players, [guestColor]: cleanName(action.name) } })
      return
    }
    if (action.type === 'chat') {
      if (typeof action.text !== 'string') return
      const text = action.text.trim().slice(0, 300)
      if (!text) return
      const key = peerId || 'self'
      if (Date.now() - (lastChat.current[key] || 0) < 500) { fail('慢一点，让每句话都有回响。', peerId); return }
      lastChat.current[key] = Date.now()
      const chat: ChatMessage = { id: messageId(), name: local ? nicknameRef.current : current.players[by], text, system: false, time: Date.now() }
      commit({ ...current, chat: [...current.chat, chat].slice(-120) })
      return
    }
    if (action.type === 'config') {
      if (peerId || !validConfig(action.config) || (!local && current.phase !== 'waiting') || (local && current.game.moves.length > 0 && current.phase !== 'finished')) return
      const next = initialSession(action.config)
      next.chat = current.chat
      next.phase = local ? 'playing' : 'waiting'
      next.guestConnected = current.guestConnected
      next.hostColor = current.hostColor
      next.players = current.players
      next.clockStarted = local && action.config.timed ? Date.now() : null
      commit(next)
      try { localStorage.setItem('yijian-config', JSON.stringify(action.config)) } catch { /* storage is optional */ }
      return
    }
    if (action.type === 'start') {
      if (local || peerId || current.phase !== 'waiting') return
      if (!current.guestConnected) { fail('棋友还没入座，先把房间号分享给 Ta 吧。'); return }
      const choice = current.config.colorChoice
      const hostColor: Color = choice === 'white' ? 'white' : choice === 'nigiri' ? (crypto.getRandomValues(new Uint8Array(1))[0] % 2 ? 'white' : 'black') : 'black'
      const guestName = current.players[opposite(current.hostColor)]
      const next: Session = {
        ...current, game: createGame(current.config), phase: 'playing', hostColor,
        players: { [hostColor]: nicknameRef.current, [opposite(hostColor)]: guestName } as Record<Color, string>,
        clocks: { black: current.config.minutes * 60000, white: current.config.minutes * 60000 },
        clockStarted: current.config.timed ? Date.now() : null,
        dead: [], confirmations: [], result: null, undoRequested: null, resumeAt: 0, scoringVersion: 0,
      }
      commit(addSystem(next, `对局开始。${next.players.black}执黑，${next.players.white}执白。${choice === 'nigiri' ? '猜先已完成。' : ''}`))
      return
    }
    if (action.type === 'restart') {
      if (peerId || (!local && current.phase !== 'finished')) return
      const next = initialSession(current.config)
      next.chat = current.chat
      next.phase = local ? 'playing' : 'waiting'
      next.guestConnected = current.guestConnected
      next.players = current.players
      next.hostColor = current.hostColor
      next.clockStarted = local && next.config.timed ? Date.now() : null
      commit(addSystem(next, local ? '新的一局，新的天地。' : '房主准备了新对局，等待开始。'))
      return
    }
    if (!local && !current.guestConnected) { fail('连接已中断，对局已暂停。', peerId); return }
    current = settleClock(current)
    if (current.phase === 'finished') { if (stateRef.current.phase !== 'finished') commit(current); return }
    if (action.type === 'play' || action.type === 'pass') {
      if (current.phase !== 'playing') return
      if (!local && by !== current.game.turn) { fail('还没轮到你落子。', peerId); return }
      if (current.undoRequested) { fail('请先处理悔棋申请。', peerId); return }
      if (action.type === 'play') {
        if (!Number.isInteger(action.x) || !Number.isInteger(action.y)) return
        const result = playMove(current.game, action.x, action.y)
        if (!result.ok) { fail(result.error, peerId); return }
        commit({ ...current, game: result.game })
      } else {
        const game = passMove(current.game)
        const scoring = game.consecutivePasses >= 2
        let next: Session = { ...current, game, phase: scoring ? 'scoring' : 'playing', clockStarted: scoring ? null : current.clockStarted, scoringVersion: scoring ? current.scoringVersion + 1 : current.scoringVersion }
        next = addSystem(next, `${current.players[by]}停一手。${scoring ? '双方连续停一手，请共同标记死子并确认终局。' : ''}`)
        commit(next)
      }
      return
    }
    if (action.type === 'resign') {
      if (current.phase !== 'playing' && current.phase !== 'scoring') return
      commit(addSystem({ ...current, phase: 'finished', clockStarted: null, result: { winner: opposite(by), reason: 'resign' }, undoRequested: null }, `${current.players[by]}认输，对局结束。`))
      return
    }
    if (action.type === 'undo') {
      if (current.phase !== 'playing' || !current.game.moves.length || current.undoRequested) return
      if (current.game.moves.length <= current.resumeAt) { fail('恢复对局后，只能撤回续弈阶段的落子。', peerId); return }
      if (local) commit({ ...current, game: undoCurrent(current) })
      else commit(addSystem({ ...current, undoRequested: by }, `${current.players[by]}申请撤回最后一手。计时继续。`))
      return
    }
    if (action.type === 'undo-answer') {
      if (typeof action.accept !== 'boolean' || !current.undoRequested || by === current.undoRequested) return
      commit(addSystem({ ...current, game: action.accept ? undoCurrent(current) : current.game, undoRequested: null }, action.accept ? '对方同意悔棋，已撤回最后一手；用时不退还。' : '对方婉拒了悔棋申请。'))
      return
    }
    if (action.type === 'resume') {
      if (current.phase !== 'scoring') return
      commit(addSystem({ ...current, phase: 'playing', game: { ...current.game, consecutivePasses: 0 }, resumeAt: current.game.moves.length, scoringVersion: current.scoringVersion + 1, dead: [], confirmations: [], clockStarted: current.config.timed ? Date.now() : null }, '已恢复对局，请继续落子确认有争议的死活。'))
      return
    }
    if (action.type === 'dead') {
      if (current.phase !== 'scoring' || !Number.isInteger(action.index) || !current.game.board[action.index]) return
      const group = groupAt(current.game.board, current.game.size, action.index)
      const dead = new Set(current.dead)
      if (group.every(index => dead.has(index))) group.forEach(index => dead.delete(index))
      else group.forEach(index => dead.add(index))
      commit({ ...current, dead: [...dead], confirmations: [], scoringVersion: current.scoringVersion + 1 })
      return
    }
    if (action.type === 'confirm') {
      if (current.phase !== 'scoring') return
      if (action.version !== current.scoringVersion) { fail('死子标记已更新，请查看最新棋盘后重新确认。', peerId); return }
      const confirmations: Color[] = local ? ['black', 'white'] : [...new Set([...current.confirmations, by])]
      if (confirmations.length < 2) { commit({ ...current, confirmations }); return }
      const score = scorePosition(current.game, current.config.komi, current.dead)
      commit(addSystem({ ...current, phase: 'finished', confirmations, result: { winner: score.winner, reason: 'score', margin: score.margin }, clockStarted: null }, '双方已确认死子与终局结果。感谢这场手谈。'))
    }
  }

  callbacksRef.current = {
    onMessage: (message, peerId) => {
      if (!message || typeof message !== 'object') return
      const data = message as Record<string, unknown>
      if (modeRef.current === 'host') {
        if (data.type === 'action') processRef.current(data.action, peerId)
        return
      }
      if (modeRef.current !== 'guest') return
      if (data.type === 'notice' && typeof data.text === 'string') setToast(data.text.slice(0, 200))
      if (data.type === 'rejected') {
        const room = transport.current
        transport.current = null; modeRef.current = 'local'; setMode('local'); setRoomCode('')
        room?.close(); store(initialSession(stateRef.current.config), false)
        setToast('这个房间已经有两位棋友了，请创建一个新房间。')
      }
      if (data.type === 'snapshot') {
        const next = unpackSession(data.session)
        if (!next || !validConfig(next.config) || !next.game || !Array.isArray(next.game.board) || next.game.board.length !== next.config.size ** 2 || !Array.isArray(next.chat) || !Number.isFinite(next.revision)) return
        if (next.revision >= stateRef.current.revision) {
          if (typeof data.serverNow === 'number') setClockOffset(data.serverNow - Date.now())
          store(next, false)
        }
      }
    },
    onPeerJoin: peerId => {
      if (modeRef.current !== 'host') return
      if (remotePeer.current && remotePeer.current !== peerId) { try { transport.current?.sendTo(peerId, { type: 'rejected' }) } catch { /* Already closed. */ } return }
      remotePeer.current = peerId
      const current = stateRef.current
      commit(addSystem({ ...current, guestConnected: true, clockStarted: current.phase === 'playing' && current.config.timed ? Date.now() : null }, '棋友已入座，可以开始一局了。'))
    },
    onPeerLeave: peerId => {
      if (modeRef.current !== 'host' || peerId !== remotePeer.current) return
      const current = settleClock(stateRef.current)
      if (current.phase === 'waiting' || current.phase === 'finished') remotePeer.current = null
      commit(addSystem({ ...current, guestConnected: false, clockStarted: null }, '棋友连接已断开，计时已暂停。进行中的棋局请保存棋谱后重新开房。'))
    },
    onStatus: (status, message) => {
      setConnection(status)
      if (message) setToast(message)
      if ((status === 'error' || status === 'disconnected') && modeRef.current !== 'local') {
        const current = stateRef.current
        if (current.clockStarted !== null) {
          if (modeRef.current === 'host') commit({ ...settleClock(current), clockStarted: null })
          else {
            const color = current.game.turn
            store({ ...current, clocks: { ...current.clocks, [color]: Math.max(0, current.clocks[color] - Math.max(0, Date.now() + clockOffset - current.clockStarted)) }, clockStarted: null }, false)
          }
        }
      }
    },
  }

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (modeRef.current === 'guest') return
      const current = stateRef.current
      if (!current.config.timed || current.phase !== 'playing' || current.clockStarted === null) return
      const next = settleClock(current)
      if (next.phase === 'finished') commit(next)
    }, 250)
    return () => window.clearInterval(timer)
    // Refs carry the current authority and session into this timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function action(value: Action) {
    if (modeRef.current === 'guest') {
      if (connection !== 'connected') { setToast('连接已断开，请保存棋谱后重新加入。'); return }
      try { transport.current?.send({ type: 'action', action: value }) } catch { setToast('消息发送失败，请检查房间连接。') }
    } else processRef.current(value)
  }
  function setNickname(value: string) {
    const next = cleanName(value)
    setNicknameState(next); nicknameRef.current = next
    try { localStorage.setItem('yijian-name', next) } catch { /* storage is optional */ }
    if (modeRef.current === 'guest') { try { transport.current?.send({ type: 'action', action: { type: 'hello', name: next } }) } catch { setToast('昵称更新失败，连接已断开。') } }
    else if (modeRef.current === 'host') commit({ ...stateRef.current, players: { ...stateRef.current.players, [stateRef.current.hostColor]: next } })
  }
  function leaveRoom() {
    const room = transport.current
    transport.current = null; remotePeer.current = null; modeRef.current = 'local'
    connecting.current?.abort(); connecting.current = null
    room?.close()
    setMode('local'); setRoomCode(''); setConnection('disconnected'); setBusy(false); setClockOffset(0)
    store(initialSession(stateRef.current.config), false)
  }
  async function connect(kind: 'create' | 'join', code?: string) {
    if (busy || transport.current) return false
    setBusy(true)
    const controller = new AbortController()
    connecting.current = controller
    const callbacks: RoomCallbacks = {
      onMessage: (...args) => callbacksRef.current.onMessage(...args),
      onPeerJoin: (...args) => callbacksRef.current.onPeerJoin?.(...args),
      onPeerLeave: (...args) => callbacksRef.current.onPeerLeave?.(...args),
      onStatus: (...args) => callbacksRef.current.onStatus?.(...args),
    }
    try {
      const room = kind === 'create' ? await createRoom(callbacks, controller.signal) : await joinRoom(code || '', callbacks, controller.signal)
      if (controller.signal.aborted) { room.close(); return false }
      transport.current = room; remotePeer.current = null
      modeRef.current = kind === 'create' ? 'host' : 'guest'
      setMode(modeRef.current); setRoomCode(room.code); setConnection('connected'); setClockOffset(0)
      const next = initialSession(stateRef.current.config)
      next.phase = 'waiting'; next.clockStarted = null
      next.players = { black: nicknameRef.current, white: '等待棋友' }
      next.chat = [systemMessage(kind === 'create' ? `房间 ${room.code} 已创建，分享房间号，邀请棋友入座。` : `已加入房间 ${room.code}，等待房主开始。`)]
      store(next, false)
      if (kind === 'join') room.send({ type: 'action', action: { type: 'hello', name: nicknameRef.current } })
      setToast(kind === 'create' ? '房间已创建，邀请棋友来下一局吧。' : '已连接，正在同步棋局。')
      return true
    } catch (error) {
      if (!controller.signal.aborted) setToast(error instanceof Error ? error.message : '连接失败，请检查网络后重试。')
      setConnection('disconnected')
      return false
    } finally {
      if (connecting.current === controller) { connecting.current = null; setBusy(false) }
    }
  }

  return {
    session, mode, connection, roomCode, busy, toast, setToast, nickname, setNickname, clockOffset,
    ownColor: mode === 'local' ? null : mode === 'host' ? session.hostColor : opposite(session.hostColor),
    action, createOnline: () => connect('create'), joinOnline: (code: string) => connect('join', code), leaveRoom,
    cancelConnect: () => { connecting.current?.abort(); setBusy(false) },
  }
}
