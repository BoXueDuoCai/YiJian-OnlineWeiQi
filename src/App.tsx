import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowDownToLine, ArrowRight, Check, ChevronRight, CircleHelp, Clock3, Copy, DoorOpen, Flag, Hash, Infinity as InfinityIcon, Leaf, Link2, ListOrdered, LoaderCircle, MapPin, MessageCircle, Plus, RotateCcw, Send, Settings2, ShieldCheck, Sparkles, Sprout, SquareArrowOutUpRight, Undo2, Users, Volume2, VolumeX, Wifi, WifiOff, X, ChartNoAxesCombined } from 'lucide-react'
import Board from './components/Board'
import { estimateScore, formatCoordinate, scorePosition, toSgf } from './lib/go'
import type { Color, GameConfig } from './lib/go'
import { useMatch } from './lib/useMatch'
import type { GameResult } from './lib/useMatch'

type Dialog = 'join' | 'guide' | 'resign' | 'restart' | 'leave' | 'history' | 'create' | null
const colorName = (color: Color) => color === 'black' ? '黑方' : '白方'
const komiLabel = (config: GameConfig) => config.komiRule === 'modern' ? '黑贴 3¾ 子' : config.komiRule === 'classic' ? '黑贴 2¾ 子' : `黑贴 ${config.komi} 目`
const clockText = (ms: number) => { const seconds = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}` }
function resultText(result: GameResult | null) {
  if (!result) return ''
  if (result.winner === 'draw') return '握手言和 · 和棋'
  return `${colorName(result.winner)}${result.reason === 'resign' ? '中盘胜' : result.reason === 'time' ? '超时胜' : `胜 ${result.margin} 目`}`
}

function DialogBox({ title, subtitle, children, onClose }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const oldOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const frame = requestAnimationFrame(() => (box.current?.querySelector('input, button') as HTMLElement | null)?.focus())
    const handle = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
      if (event.key === 'Tab') {
        const elements = Array.from(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]') || [])
        const first = elements[0], last = elements.at(-1)
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }
    document.addEventListener('keydown', handle)
    return () => { cancelAnimationFrame(frame); document.body.style.overflow = oldOverflow; document.removeEventListener('keydown', handle); previous?.focus() }
  }, [])
  return <div className="dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="dialog" ref={box} role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <button className="icon-button dialog-close" aria-label="关闭弹窗" onClick={onClose}><X size={20}/></button>
      <div className="dialog-emblem"><Sprout size={25}/></div>
      <h2 id="dialog-title">{title}</h2>{subtitle && <p className="dialog-subtitle">{subtitle}</p>}
      {children}
    </div>
  </div>
}

function App() {
  const match = useMatch()
  const { session, mode, ownColor, roomCode, connection, busy, nickname, action } = match
  const { game, config, phase } = session
  const [dialog, setDialog] = useState<Dialog>(null)
  const [joinCode, setJoinCode] = useState('')
  const [nameDraft, setNameDraft] = useState(nickname)
  const [coordinates, setCoordinates] = useState(true)
  const [moveNumbers, setMoveNumbers] = useState(false)
  const [showEstimate, setShowEstimate] = useState(false)
  const [sound, setSound] = useState(false)
  const [chat, setChat] = useState('')
  const [now, setNow] = useState(Date.now())
  const chatEnd = useRef<HTMLDivElement>(null)
  const audio = useRef<AudioContext | null>(null)
  const online = mode !== 'local'
  const disconnected = online && (connection !== 'connected' || (phase === 'playing' && !session.guestConnected))
  const canPlay = phase === 'playing' && !disconnected && !session.undoRequested && (!ownColor || ownColor === game.turn)
  const settingsLocked = mode === 'guest' || (online ? phase !== 'waiting' : game.moves.length > 0 && phase !== 'finished')
  const scoring = phase === 'scoring'
  const finalScore = phase === 'finished' && session.result?.reason === 'score'
  const score = useMemo(() => scoring || finalScore ? scorePosition(game, config.komi, session.dead) : estimateScore(game, config.komi), [game, config.komi, session.dead, scoring, finalScore])
  const scoreVisible = showEstimate || scoring || finalScore
  const last = game.moves.at(-1)
  const isUndoRecipient = ownColor && session.undoRequested && ownColor !== session.undoRequested
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('room')
    if (code && /^\d{6}$/.test(code)) { setJoinCode(code); setDialog('join') }
  }, [])
  useEffect(() => {
    if (!config.timed || phase !== 'playing') return
    const timer = window.setInterval(() => setNow(Date.now()), 200)
    return () => window.clearInterval(timer)
  }, [config.timed, phase])
  useEffect(() => { if (chatEnd.current) chatEnd.current.scrollTop = chatEnd.current.scrollHeight }, [session.chat.length])
  useEffect(() => () => { void audio.current?.close() }, [])

  function setConfig(patch: Partial<GameConfig>) { action({ type: 'config', config: { ...config, ...patch } }) }
  function changeColor(choice: GameConfig['colorChoice']) {
    setConfig({ colorChoice: choice, ...(choice === 'handicap' ? { komi: .5, komiRule: 'custom' as const } : config.colorChoice === 'handicap' ? { komi: 7.5, komiRule: 'modern' as const } : {}) })
  }
  function play(x: number, y: number) {
    action({ type: 'play', x, y })
    if (sound && canPlay && !game.board[y * game.size + x]) {
      try {
        audio.current ??= new AudioContext()
        const ctx = audio.current
        void ctx.resume()
        const oscillator = ctx.createOscillator(), gain = ctx.createGain()
        oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(780, ctx.currentTime); oscillator.frequency.exponentialRampToValueAtTime(220, ctx.currentTime + .035)
        gain.gain.setValueAtTime(.09, ctx.currentTime); gain.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .075)
        oscillator.connect(gain); gain.connect(ctx.destination); oscillator.start(); oscillator.stop(ctx.currentTime + .08)
      } catch { /* Sound is optional. */ }
    }
  }
  async function copy(text: string, success: string) {
    try { await navigator.clipboard.writeText(text); match.setToast(success) }
    catch { match.setToast(`请手动复制：${text}`) }
  }
  async function createOnline() {
    match.setNickname(nameDraft)
    const created = await match.createOnline()
    if (created) { setDialog(null); setShowEstimate(false) }
  }
  async function join(event: FormEvent) {
    event.preventDefault()
    if (!/^\d{6}$/.test(joinCode)) return
    match.setNickname(nameDraft)
    const joined = await match.joinOnline(joinCode)
    if (joined) { setDialog(null); setShowEstimate(false) }
  }
  function download() {
    let result: string | undefined
    if (session.result) {
      const value = session.result
      result = value.winner === 'draw' ? '0' : `${value.winner === 'black' ? 'B' : 'W'}+${value.reason === 'resign' ? 'R' : value.reason === 'time' ? 'T' : value.margin}`
    }
    const blob = new Blob([toSgf(game, config, session.players, result)], { type: 'application/x-go-sgf;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a'); link.href = url; link.download = `弈间-${game.size}路-${new Date().toISOString().slice(0, 10)}.sgf`; link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    match.setToast('棋谱已导出为 SGF，可用围棋软件打开。')
  }
  function remaining(color: Color) {
    return session.clocks[color] - (config.timed && phase === 'playing' && game.turn === color && session.clockStarted !== null ? Math.max(0, now + match.clockOffset - session.clockStarted) : 0)
  }
  const closeDialog = () => { if (busy) match.cancelConnect(); setDialog(null) }
  const roomStatus = !online ? '本地双人' : connection !== 'connected' ? '连接中断' : phase === 'waiting' ? session.guestConnected ? '棋友已入座' : '等待棋友' : '在线对弈'
  const statusText = phase === 'waiting' ? session.guestConnected ? '棋友已就位，房主可以开始对局' : '茶已备好，静候棋友入座' : phase === 'finished' ? resultText(session.result) : disconnected ? '连接中断，棋局与计时已暂停' : scoring ? '数子时间 · 点击棋子标记或取消死子' : session.undoRequested ? '等待处理悔棋申请 · 计时继续' : `轮到${colorName(game.turn)}落子${ownColor ? ownColor === game.turn ? ' · 该你了' : ' · 静候对方' : ' · 从容下一手'}`

  return <>
    <header className="site-header">
      <a className="brand" href={window.location.pathname} aria-label="弈间首页"><span className="brand-mark"><i/><i/></span><span className="brand-name">弈间<span>YI JIAN</span></span><span className="brand-divider"/><span className="brand-description">在线围棋</span></a>
      <nav className="header-nav" aria-label="主导航"><button className="nav-active" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>对弈大厅</button><button onClick={() => setDialog('guide')}>对局指南<SquareArrowOutUpRight size={12}/></button></nav>
      <div className="header-note"><span className="live-dot"/>此刻，宜手谈<span className="header-date">一棋 · 一会</span></div>
    </header>

    <main className="page-shell">
      <section className="hero">
        <div><div className="eyebrow"><span/> A LITTLE SPACE FOR THE GAME OF GO</div><h1>落子之间，自有<span>天地。</span><svg viewBox="0 0 150 12" aria-hidden="true"><path d="M3 8Q74 0 146 7"/></svg></h1><p>与好友相约一盘，让纷扰留在棋盘之外。</p></div>
        <div className="hero-aside"><div className="hero-stones"><i/><i/><span>一</span></div><p>黑白相逢，皆是知己。</p><span>LESS NOISE, MORE GO.</span></div>
      </section>

      <div className="main-grid">
        <section className="game-card">
          <div className="game-heading"><div><span className="small-square"/><h2>一局手谈</h2><span className={`mode-tag ${online ? 'is-online' : ''}`}>{online ? <Wifi size={11}/> : <Users size={11}/>} {roomStatus}</span></div><button className={`text-button estimate-button ${scoreVisible ? 'selected' : ''}`} aria-pressed={scoreVisible} onClick={() => setShowEstimate(!showEstimate)} disabled={scoring || !!finalScore}><ChartNoAxesCombined size={15}/>形势判断</button></div>
          <div className="players-row">
            {(['black', 'white'] as Color[]).map(color => <div key={color} className={`player-card ${phase === 'playing' && game.turn === color ? 'active-player' : ''}`}>
              <span className={`player-stone ${color}`}/><div className="player-info"><strong>{session.players[color]}{ownColor === color && <em>你</em>}</strong><span>{colorName(color)} · 提子 {game.captures[color]}</span></div>
              <div className={`player-time ${config.timed && remaining(color) < 60000 ? 'urgent' : ''}`}>{config.timed ? <><strong>{clockText(remaining(color))}</strong><span>每方总用时</span></> : <><InfinityIcon size={25}/><span>不限时</span></>}</div>
            </div>)}
          </div>
          <div className="board-stage"><div className="board-caption"><span>{game.size} 路棋盘<span className="caption-dot">·</span>{komiLabel(config)}</span><span>第 <b>{game.moves.length}</b> 手</span></div>
            <Board game={game} canPlay={canPlay} scoring={scoring} dead={session.dead} ownership={scoreVisible ? score.ownership : undefined} coordinates={coordinates} moveNumbers={moveNumbers} onPlay={play} onDead={index => action({ type: 'dead', index })}/>
            <div className="board-under"><span>{last ? `上一手：${colorName(last.color)} ${last.pass ? '停一手' : formatCoordinate(last.x, last.y, game.size)}` : <><Leaf size={12}/>方寸之间，静待第一手</>}</span><div><button className={`icon-button ${coordinates ? 'toggled' : ''}`} aria-label="显示坐标" title="显示坐标" aria-pressed={coordinates} onClick={() => setCoordinates(!coordinates)}><MapPin size={16}/></button><button className={`icon-button ${moveNumbers ? 'toggled' : ''}`} aria-label="显示手数" title="显示手数" aria-pressed={moveNumbers} onClick={() => setMoveNumbers(!moveNumbers)}><ListOrdered size={17}/></button><button className="icon-button" aria-label={sound ? '关闭落子音效' : '开启落子音效'} title={sound ? '关闭落子音效' : '开启落子音效'} onClick={() => setSound(!sound)}>{sound ? <Volume2 size={17}/> : <VolumeX size={17}/>}</button></div></div>
          </div>

          {scoreVisible && <div className="score-panel"><div className="score-heading"><strong><Sparkles size={14}/>{scoring || finalScore ? '终局数子' : '当前形势估算'}</strong><span>{score.winner === 'draw' ? '双方相当' : `${colorName(score.winner)}${scoring || finalScore ? '领先' : '约领先'} ${score.margin} 目`}</span></div><div className="score-track"><span style={{ flex: Math.max(1, score.black.total) }}/><span style={{ flex: Math.max(1, score.neutral) }}/><span style={{ flex: Math.max(1, score.white.total) }}/></div><div className="score-labels"><span><i className="mini-stone black"/>黑 {score.black.total}</span><span>未定 {score.neutral}</span><span>白 {score.white.total}（含贴目）<i className="mini-stone white"/></span></div><p>{scoring ? '点击整组棋子标记死子。双方确认后结束；存在争议时可恢复对局。' : finalScore ? '按双方确认的死子，以中国规则数子法计算面积。' : '基于局部距离与围空的粗略估算，未分析死活、劫争与双活，仅供参考。'}</p></div>}

          <div className={`turn-status ${phase === 'finished' ? 'finished-status' : ''}`} role="status"><span className={`status-indicator ${game.turn}`} />{statusText}{phase === 'playing' && !disconnected && <span className="status-tail">{config.timed ? <><Clock3 size={12}/>限时对局</> : <><InfinityIcon size={14}/>慢慢来，不限时</>}</span>}</div>
          {isUndoRecipient && <div className="request-banner"><span>棋友想撤回最后一手，同意吗？</span><div><button onClick={() => action({ type: 'undo-answer', accept: false })}>婉拒</button><button onClick={() => action({ type: 'undo-answer', accept: true })}><Check size={14}/>同意</button></div></div>}
          <div className="game-actions">
            {phase === 'waiting' ? <button className="button primary start-game" disabled={mode !== 'host' || !session.guestConnected || disconnected} onClick={() => action({ type: 'start' })}><Sprout size={17}/>{mode === 'guest' ? '等待房主开始' : session.guestConnected ? '开始对局' : '等待棋友入座'}</button> : scoring ? <><button className="button primary" disabled={disconnected || (!!ownColor && session.confirmations.includes(ownColor))} onClick={() => action({ type: 'confirm', version: session.scoringVersion })}><Check size={17}/>{ownColor && session.confirmations.includes(ownColor) ? '已确认，等待对方' : '确认终局'}</button><button className="button secondary" disabled={disconnected} onClick={() => action({ type: 'resume' })}><RotateCcw size={16}/>恢复对局</button></> : phase === 'finished' ? <button className="button primary" disabled={mode === 'guest'} onClick={() => { action({ type: 'restart' }); setShowEstimate(false) }}><RotateCcw size={17}/>{mode === 'guest' ? '等待房主再开一局' : '再来一局'}</button> : <><button className="button secondary pass-button" disabled={!canPlay} onClick={() => action({ type: 'pass' })}><ChevronRight size={18}/>停一手 <span>PASS</span></button><button className="action-button" disabled={!game.moves.length || !!session.undoRequested || disconnected} onClick={() => action({ type: 'undo' })}><Undo2 size={16}/>{session.undoRequested ? '申请中' : '悔棋'}</button><button className="action-button resign-button" disabled={disconnected} onClick={() => setDialog('resign')}><Flag size={15}/>认输</button></>}
            <div className="action-spacer"/><button className="icon-button" aria-label="查看落子记录" title="落子记录" onClick={() => setDialog('history')}><ListOrdered size={18}/></button><button className="icon-button" aria-label="导出 SGF 棋谱" title="导出棋谱" onClick={download}><ArrowDownToLine size={18}/></button>
          </div>
        </section>

        <aside className="sidebar">
          <section className={`room-card ${online ? 'room-active' : ''}`}>
            <div className="room-card-top"><span className="room-icon"><DoorOpen size={22}/></span><span className="tiny-label">{online ? 'YOUR LITTLE GO ROOM' : 'GOOD GAMES, BETTER COMPANY'}</span><span className="room-top-dot"/></div>
            <h2>{online ? <>房间 <span className="room-number">{roomCode}</span></> : '好棋，值得一起下。'}</h2>
            <p>{online ? mode === 'host' ? session.guestConnected ? '棋友已入座，祝你们手谈愉快。' : '把房间号分享给好友，等 Ta 入座。' : '已加入棋友的房间，静候一场好棋。' : '开一间小小棋室，邀好友来坐坐。'}</p>
            {online ? <><div className="room-buttons"><button className="button primary" onClick={() => void copy(roomCode, '房间号已复制，发给棋友就好。')}><Copy size={15}/>复制房间号</button><button className="button room-share" aria-label="复制邀请链接" title="复制邀请链接" onClick={() => void copy(`${window.location.origin}${window.location.pathname}?room=${roomCode}`, '邀请链接已复制。')}><Link2 size={18}/></button></div><div className="room-footer"><span><span className={`live-dot ${disconnected ? 'offline' : ''}`}/>{session.guestConnected ? '2 / 2 已入座' : mode === 'guest' ? '正在同步房间' : '1 / 2 已入座'}</span><button onClick={() => setDialog('leave')}>离开房间<ArrowRight size={12}/></button></div></> : <div className="room-buttons"><button className="button primary" disabled={busy} onClick={() => { setNameDraft(nickname); setDialog('create') }}><Plus size={17}/>创建房间</button><button className="button room-join" disabled={busy} onClick={() => { setNameDraft(nickname); setDialog('join') }}><Hash size={16}/>加入房间</button></div>}
          </section>

          <section className="settings-card panel"><div className="panel-heading"><h2><Settings2 size={16}/>对局设置</h2><span>{settingsLocked ? '本局已锁定' : online ? '房主设置' : '随心开局'}</span></div>
            <fieldset disabled={settingsLocked}>
              <div className="setting-field"><label>棋盘大小</label><div className="size-options">{([9, 13, 19] as const).map(size => <button key={size} aria-pressed={config.size === size} className={config.size === size ? 'chosen' : ''} onClick={() => setConfig({ size })}><strong>{size}<span>路</span></strong><small>{size === 9 ? '短局练习' : size === 13 ? '轻松一局' : '经典对弈'}</small>{config.size === size && <Check size={11}/>}</button>)}</div></div>
              <div className="setting-field"><div className="field-label"><label>贴目方式</label><button className="help-button" aria-label="了解贴目规则" onClick={() => setDialog('guide')}><CircleHelp size={13}/></button></div><div className="segmented komi-options"><button className={config.komiRule === 'modern' ? 'chosen' : ''} aria-pressed={config.komiRule === 'modern'} onClick={() => setConfig({ komiRule: 'modern', komi: 7.5 })}>新版<span>3¾ 子</span></button><button className={config.komiRule === 'classic' ? 'chosen' : ''} aria-pressed={config.komiRule === 'classic'} onClick={() => setConfig({ komiRule: 'classic', komi: 5.5 })}>旧版<span>2¾ 子</span></button></div><div className="custom-komi"><span>中国规则 · 数子法</span><select aria-label="自定义贴目" value={config.komi} onChange={event => { const komi = Number(event.target.value); setConfig({ komi, komiRule: komi === 7.5 ? 'modern' : komi === 5.5 ? 'classic' : 'custom' }) }}><option value="7.5">7.5 目</option><option value="5.5">5.5 目</option><option value="6.5">6.5 目</option><option value="0.5">0.5 目</option><option value="0">不贴目</option></select></div></div>
              <div className="setting-field"><label>执子方式</label><div className="segmented color-options">{([{ value: 'nigiri', label: '猜先' }, { value: 'black', label: '执黑 / 让先' }, { value: 'white', label: '执白' }, { value: 'handicap', label: '让子' }] as const).map(option => <button key={option.value} className={config.colorChoice === option.value ? 'chosen' : ''} aria-pressed={config.colorChoice === option.value} onClick={() => changeColor(option.value)}>{option.label}</button>)}</div>{config.colorChoice === 'handicap' && <div className="handicap-control"><label htmlFor="handicap">黑方预置</label><select id="handicap" value={config.handicap} onChange={event => setConfig({ handicap: Number(event.target.value) })}>{Array.from({ length: 8 }, (_, i) => <option key={i + 2} value={i + 2}>{i + 2} 子</option>)}</select></div>}<p className="field-hint">{online ? config.colorChoice === 'nigiri' ? '开始时随机分配黑白，公平猜先。' : config.colorChoice === 'white' ? '房主执白，棋友执黑先行。' : config.colorChoice === 'handicap' ? '房主执黑受让，白方先行；默认贴 0.5 目。' : '房主执黑先行，棋友执白。' : '本地双人轮流落子；猜先与执子设置在联机时生效。'}</p></div>
              <div className="setting-field time-field"><div className="time-label"><span><Clock3 size={14}/>对局计时</span><button className={`switch ${config.timed ? 'on' : ''}`} role="switch" aria-checked={config.timed} aria-label="开启限时对局" onClick={() => setConfig({ timed: !config.timed })}><span/></button></div>{config.timed ? <div className="timer-options"><span>每方总用时</span><select aria-label="每方总用时" value={config.minutes} onChange={event => setConfig({ minutes: Number(event.target.value) })}>{[1, 5, 10, 15, 30, 60, 90].map(minute => <option key={minute} value={minute}>{minute} 分钟</option>)}</select></div> : <p className="field-hint">默认不限时，享受每一手思考的时间。</p>}</div>
            </fieldset>
            {mode === 'local' && game.moves.length > 0 && phase !== 'finished' && <button className="reset-settings" onClick={() => setDialog('restart')}><RotateCcw size={12}/>重新开局以调整设置</button>}
          </section>

          <section className="chat-card panel"><div className="panel-heading"><h2><MessageCircle size={16}/>棋间闲聊<span className="chat-count">{session.chat.filter(message => !message.system).length}</span></h2><span className="chat-presence">{online ? disconnected ? <WifiOff size={13}/> : <span className="live-dot"/> : <Leaf size={12}/>} {online ? disconnected ? '已断开' : '房间聊天' : '以棋会友'}</span></div><div className="chat-messages" ref={chatEnd} role="log" aria-label="聊天记录" aria-live="polite">{session.chat.map(message => message.system ? <div key={message.id} className="system-message"><span/>{message.text}</div> : <div className={`chat-message ${message.name === nickname ? 'own-message' : ''}`} key={message.id}><div><strong>{message.name}</strong><time>{new Date(message.time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</time></div><p>{message.text}</p></div>)}</div><form className="chat-form" onSubmit={event => { event.preventDefault(); if (!chat.trim()) return; action({ type: 'chat', text: chat }); setChat('') }}><input aria-label="聊天消息" maxLength={300} placeholder="落子之余，说点什么…" value={chat} onChange={event => setChat(event.target.value)} disabled={online && connection !== 'connected'}/><button aria-label="发送消息" disabled={!chat.trim() || (online && connection !== 'connected')}><Send size={16}/></button></form></section>
          <div className="sidebar-note"><ShieldCheck size={13}/><span>浏览器直连 · 无需注册 · 棋谱随时带走</span></div>
        </aside>
      </div>
      <footer className="site-footer"><span className="footer-brand"><span className="footer-logo">弈间</span>让每一场相逢，都有一局好棋。</span><div><span>为热爱围棋的你而作</span><button onClick={() => setDialog('guide')}>关于弈间<ArrowRight size={12}/></button></div></footer>
    </main>
    {match.toast && <div className="toast" role="status"><Check size={17}/><span>{match.toast}</span><button aria-label="关闭提示" onClick={() => match.setToast('')}><X size={15}/></button></div>}
    {dialog && <DialogBox title={dialog === 'join' ? '棋友在等你。' : dialog === 'create' ? '开一间属于你们的棋室。' : dialog === 'guide' ? '手谈，从这里开始。' : dialog === 'history' ? '每一手，皆有来处。' : dialog === 'resign' ? '这一局，要先放下吗？' : dialog === 'leave' ? '暂别这一间棋室？' : '从第一手，重新开始。'} subtitle={dialog === 'join' ? '输入六位房间号，赴一场黑白之约。' : dialog === 'create' ? '无需注册，分享房间号就能邀请朋友。' : dialog === 'history' ? `${game.size} 路对局 · 共 ${game.moves.length} 手` : undefined} onClose={closeDialog}>
      {dialog === 'join' && <form className="join-form" onSubmit={join}><label htmlFor="nickname-join">棋友怎么称呼你？</label><input id="nickname-join" maxLength={16} value={nameDraft} onChange={event => setNameDraft(event.target.value)} placeholder="取一个棋友能认出的名字" disabled={busy}/><label htmlFor="room-code">六位房间号</label><div className="room-code-input"><Hash size={22}/><input id="room-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="000000" autoComplete="off" value={joinCode} onChange={event => setJoinCode(event.target.value.replace(/\D/g, '').slice(0, 6))} required disabled={busy}/></div>{game.moves.length > 0 && <p className="dialog-warning">加入房间会结束当前本地对局，建议先导出棋谱。</p>}<button className="button primary full-width" disabled={busy || joinCode.length !== 6}>{busy ? <LoaderCircle className="spin" size={17}/> : <DoorOpen size={17}/>} {busy ? '正在连接棋室…' : '入座，准备对弈'}<ArrowRight size={16}/></button><p className="form-footnote">两位棋友需保持页面打开。建议使用最新版浏览器。</p></form>}
      {dialog === 'create' && <form className="join-form" onSubmit={event => { event.preventDefault(); void createOnline() }}><label htmlFor="nickname-create">你的棋友昵称</label><input id="nickname-create" maxLength={16} value={nameDraft} onChange={event => setNameDraft(event.target.value)} disabled={busy}/><div className="create-summary"><span>{config.size} 路棋盘</span><span>{komiLabel(config)}</span><span>{config.timed ? `每方 ${config.minutes} 分钟` : '不限时'}</span></div>{game.moves.length > 0 && <p className="dialog-warning">创建房间会结束当前本地对局，建议先导出棋谱。</p>}<button className="button primary full-width" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17}/> : <Plus size={17}/>} {busy ? '正在准备你的棋室…' : '创建房间'}<ArrowRight size={16}/></button><p className="form-footnote">房主可在开始前调整规则。联机依赖公共信令与双方网络。</p></form>}
      {dialog === 'resign' && <><p className="confirmation-copy">{colorName(ownColor || game.turn)}认输后，本局将结束。胜负之外，也有好棋值得回味。</p><div className="dialog-actions"><button className="button secondary" onClick={closeDialog}>再想一想</button><button className="button danger" onClick={() => { action({ type: 'resign' }); setDialog(null) }}><Flag size={15}/>确认认输</button></div></>}
      {dialog === 'leave' && <><p className="confirmation-copy">{mode === 'host' ? '房主离开后，房间会关闭。' : '离开后，对方会收到连接中断提示。'}尚未完成的对局将无法继续，建议先保存棋谱。</p><button className="download-before" onClick={download}><ArrowDownToLine size={15}/>先保存本局棋谱</button><div className="dialog-actions"><button className="button secondary" onClick={closeDialog}>留在这里</button><button className="button danger" onClick={() => { match.leaveRoom(); setDialog(null); setShowEstimate(false) }}>确认离开</button></div></>}
      {dialog === 'restart' && <><p className="confirmation-copy">当前棋盘将清空，随后可重新选择棋盘、贴目和计时方式。也可以先导出棋谱，留住这一局。</p><div className="dialog-actions"><button className="button secondary" onClick={download}><ArrowDownToLine size={15}/>导出棋谱</button><button className="button primary" onClick={() => { action({ type: 'restart' }); setDialog(null); setShowEstimate(false) }}><RotateCcw size={15}/>重新开局</button></div></>}
      {dialog === 'history' && <><div className="move-history">{game.moves.length ? game.moves.map((move, index) => <div key={index}><span>{index + 1}</span><i className={`mini-stone ${move.color}`}/><strong>{move.pass ? '停一手' : formatCoordinate(move.x, move.y, game.size)}</strong>{move.captured > 0 && <small>提 {move.captured}</small>}</div>) : <div className="empty-history"><Leaf size={28}/><p>棋盘还是空的，下一手就是故事的开始。</p></div>}</div><button className="button secondary full-width" onClick={download}><ArrowDownToLine size={16}/>导出 SGF 棋谱</button></>}
      {dialog === 'guide' && <div className="guide-content"><p className="guide-intro">弈间是一个无需注册的轻量围棋空间。独坐练习，或与远方的朋友相约一局。</p><article><h3><DoorOpen size={17}/>与好友开始一局</h3><p>选择规则后创建房间，把六位房间号或邀请链接发给好友。好友加入后，由房主开始对局。双方需保持页面打开；本地双人模式可以直接在同一设备轮流落子。</p></article><article><h3><Settings2 size={17}/>贴目与执子</h3><p>采用中国数子规则。新版黑贴 3¾ 子，以双方分差表示相当于白方加 7.5 目；旧版黑贴 2¾ 子，相当于 5.5 目。也可选择自定义贴目。猜先会随机分配黑白；执黑／让先由房主执黑，执白由棋友先行。让子时房主执黑受让、白方先行。</p></article><article><h3><ChartNoAxesCombined size={17}/>停一手与数子</h3><p>双方连续停一手后进入数子。点击棋子可将整组标记为死子，再次点击取消；标记变化会清除已有确认。双方确认后，以活子与围住的空点计算面积。存在死活或双活争议时，恢复对局继续落子确认。</p></article><article><h3><Sparkles size={17}/>形势判断</h3><p>对局中的形势判断使用本地距离和围空启发式估算，不是专业围棋 AI，不能准确识别死活、劫争与双活。开局阶段尤其有限，请将它作为参考。</p></article><article><h3><Clock3 size={17}/>计时与联机</h3><p>默认不限时。开启限时后使用每方总用时，时间耗尽判负，不含读秒。悔棋需对方同意，已用时间不退还。连接断开后请保存棋谱并重新开房。联机使用公共 PeerJS 信令；受限网络可能需要部署者配置 TURN 服务。棋局与聊天在房主浏览器内存中保存，刷新页面会离开房间。</p></article><div className="guide-bottom"><Leaf size={15}/>友好对弈，尊重每一手思考。</div></div>}
    </DialogBox>}
  </>
}

export default App
