import { useEffect, useId, useRef, useState } from 'react'
import { formatCoordinate, starPoints } from '../lib/go'
import type { GoGame, Color } from '../lib/go'

interface Props {
  game: GoGame
  canPlay: boolean
  scoring: boolean
  dead: number[]
  ownership?: (Color | 'neutral')[]
  coordinates: boolean
  moveNumbers: boolean
  onPlay: (x: number, y: number) => void
  onDead: (index: number) => void
}

export default function Board({ game, canPlay, scoring, dead, ownership, coordinates, moveNumbers, onPlay, onDead }: Props) {
  const id = useId().replace(/:/g, '')
  const [hover, setHover] = useState<number | null>(null)
  const [focus, setFocus] = useState(0)
  const cells = useRef<(SVGRectElement | null)[]>([])
  const size = game.size
  const pad = 47
  const span = 666
  const step = span / (size - 1)
  const radius = step * .465
  const deadSet = new Set(dead)
  const last = game.moves.at(-1)
  const numbers = new Map<number, number>()
  game.moves.forEach((move, index) => { if (!move.pass) numbers.set(move.y * size + move.x, index + 1) })
  useEffect(() => { setHover(null); setFocus(0) }, [size])
  const activate = (index: number) => {
    if (scoring) onDead(index)
    else if (canPlay) onPlay(index % size, Math.floor(index / size))
  }
  const labels = 'ABCDEFGHJKLMNOPQRST'
  return (
    <div className="board-wood">
      <svg className="go-board" viewBox="0 0 760 760" role="grid" aria-label={`${size}路围棋棋盘，使用方向键移动，回车落子`} aria-rowcount={size} aria-colcount={size} onMouseLeave={() => setHover(null)}>
        <defs>
          <radialGradient id={`${id}-black`} cx="34%" cy="25%" r="80%"><stop offset="0" stopColor="#555a56"/><stop offset=".37" stopColor="#292e2b"/><stop offset="1" stopColor="#111713"/></radialGradient>
          <radialGradient id={`${id}-white`} cx="33%" cy="24%" r="82%"><stop offset="0" stopColor="#fffefa"/><stop offset=".65" stopColor="#f3f0e8"/><stop offset="1" stopColor="#d9d8cc"/></radialGradient>
          <filter id={`${id}-shadow`} x="-30%" y="-30%" width="170%" height="180%"><feDropShadow dx=".9" dy="2" stdDeviation="1.5" floodColor="#3c2810" floodOpacity=".28"/></filter>
        </defs>
        <g stroke="#776344" strokeWidth={size === 19 ? 1.15 : 1.3} opacity=".78" shapeRendering="geometricPrecision">
          {Array.from({ length: size }, (_, i) => <g key={i}><line x1={pad + i * step} y1={pad} x2={pad + i * step} y2={pad + span}/><line x1={pad} y1={pad + i * step} x2={pad + span} y2={pad + i * step}/></g>)}
          <rect x={pad} y={pad} width={span} height={span} fill="none" strokeWidth="1.7"/>
        </g>
        <g fill="#695337">{starPoints(size).map(([x, y]) => <circle key={`${x}-${y}`} cx={pad + x * step} cy={pad + y * step} r={size === 19 ? 3.7 : 4.3}/>)}</g>
        {coordinates && <g fill="#8e7855" fontSize="16" fontFamily="'DM Sans', sans-serif" textAnchor="middle">
          {Array.from({ length: size }, (_, i) => <g key={i}><text x={pad + i * step} y="24">{labels[i]}</text><text x={pad + i * step} y="746">{labels[i]}</text><text x="22" y={pad + i * step + 5}>{size - i}</text><text x="738" y={pad + i * step + 5}>{size - i}</text></g>)}
        </g>}
        {ownership?.map((owner, index) => {
          if (owner === 'neutral' || (game.board[index] && !deadSet.has(index))) return null
          return <rect key={`t${index}`} x={pad + (index % size) * step - step * .14} y={pad + Math.floor(index / size) * step - step * .14} width={step * .28} height={step * .28} rx="1.5" fill={owner === 'black' ? '#25392f' : '#fffdf3'} stroke={owner === 'white' ? '#9d8867' : 'none'} opacity=".7"/>
        })}
        {game.board.map((color, index) => {
          if (!color) return null
          const x = index % size, y = Math.floor(index / size)
          const cx = pad + x * step, cy = pad + y * step
          const marked = deadSet.has(index)
          return <g key={index} opacity={marked ? .43 : 1}>
            <circle cx={cx} cy={cy} r={radius} fill={`url(#${id}-${color})`} stroke={color === 'black' ? '#1e251e' : '#d7d3c6'} strokeWidth=".6" filter={`url(#${id}-shadow)`}/>
            {moveNumbers && <text x={cx} y={cy + step * .11} textAnchor="middle" fontSize={step * .34} fontWeight="500" fill={color === 'black' ? '#f3eee3' : '#36473b'}>{numbers.get(index) || ''}</text>}
            {!moveNumbers && last && !last.pass && last.x === x && last.y === y && <circle cx={cx} cy={cy} r={step * .13} fill="none" stroke="#cf8569" strokeWidth="2.1"/>}
            {marked && <path d={`M${cx - step * .2},${cy - step * .2}l${step * .4},${step * .4}m0,-${step * .4}l-${step * .4},${step * .4}`} stroke="#ba4e38" strokeWidth="3"/>}
          </g>
        })}
        {hover !== null && canPlay && !scoring && !game.board[hover] && <circle pointerEvents="none" cx={pad + (hover % size) * step} cy={pad + Math.floor(hover / size) * step} r={radius} fill={game.turn === 'black' ? '#1e3025' : '#fffdf3'} opacity=".36"/>}
        {game.board.map((color, index) => <rect
          key={`cell${index}`} ref={element => { cells.current[index] = element }}
          x={pad + (index % size) * step - step / 2} y={pad + Math.floor(index / size) * step - step / 2}
          width={step} height={step} fill="transparent" role="gridcell"
          aria-label={`${formatCoordinate(index % size, Math.floor(index / size), size)}，${color === 'black' ? '黑子' : color === 'white' ? '白子' : '空点'}${deadSet.has(index) ? '，已标为死子' : ''}`}
          aria-rowindex={Math.floor(index / size) + 1} aria-colindex={index % size + 1}
          tabIndex={focus === index ? 0 : -1}
          className={`board-cell ${scoring && color ? 'markable' : canPlay && !color ? 'playable' : ''}`}
          onFocus={() => { setFocus(index); setHover(index) }} onMouseEnter={() => setHover(index)}
          onClick={() => activate(index)}
          onKeyDown={event => {
            const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -size, ArrowDown: size }
            if (event.key in offsets) {
              event.preventDefault()
              const next = index + offsets[event.key]
              if (next < 0 || next >= size * size || (event.key === 'ArrowLeft' && index % size === 0) || (event.key === 'ArrowRight' && index % size === size - 1)) return
              setFocus(next); cells.current[next]?.focus()
            } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(index) }
          }}
        />)}
      </svg>
    </div>
  )
}
