import type { Cell, GoGame, Move } from './go'
import type { Session } from './useMatch'

type WireGame = Omit<GoGame, 'board' | 'moves' | 'positionHashes'> & {
  board: string
  moves: (Omit<Move, 'board'> & { board: string })[]
}
export type WireSession = Omit<Session, 'game'> & { game: WireGame }
const encodeBoard = (board: Cell[]) => board.map(cell => cell === 'black' ? 'B' : cell === 'white' ? 'W' : '.').join('')
function decodeBoard(value: unknown, length: number): Cell[] | null {
  if (typeof value !== 'string' || value.length !== length || /[^.BW]/.test(value)) return null
  return Array.from(value, cell => cell === 'B' ? 'black' : cell === 'W' ? 'white' : null)
}

/** Compact histories keep normal long games far below the transport's 1 MiB cap. */
export function packSession(session: Session): WireSession {
  const { game } = session
  return {
    ...session,
    game: {
      size: game.size, turn: game.turn, captures: game.captures, handicap: game.handicap,
      consecutivePasses: game.consecutivePasses, board: encodeBoard(game.board),
      moves: game.moves.map(move => ({ ...move, board: encodeBoard(move.board) })),
    },
  }
}

/** Recreate exact board history, including superko hashes, after the wire transfer. */
export function unpackSession(value: unknown): Session | null {
  if (!value || typeof value !== 'object') return null
  const wire = value as WireSession
  const g = wire.game
  if (!wire.config || ![9, 13, 19].includes(wire.config.size) || !g || g.size !== wire.config.size ||
    !['black', 'white'].includes(g.turn) || !['black', 'white'].includes(wire.hostColor) || typeof wire.guestConnected !== 'boolean' ||
    !g.captures || !Number.isFinite(g.captures.black) || !Number.isFinite(g.captures.white) ||
    !Number.isInteger(g.consecutivePasses) || !Number.isInteger(g.handicap) ||
    !['waiting', 'playing', 'scoring', 'finished'].includes(wire.phase) ||
    !Array.isArray(g.moves) || g.moves.length > 2000 || !Number.isInteger(wire.revision) ||
    !Number.isInteger(wire.resumeAt) || wire.resumeAt < 0 || wire.resumeAt > g.moves.length ||
    !Number.isInteger(wire.scoringVersion) || !wire.players ||
    typeof wire.players.black !== 'string' || typeof wire.players.white !== 'string' ||
    !Array.isArray(wire.chat) || wire.chat.length > 120 ||
    !wire.chat.every(message => message && typeof message.id === 'string' && typeof message.name === 'string' && typeof message.text === 'string' && message.text.length <= 1000 && Number.isFinite(message.time)) ||
    !Array.isArray(wire.dead) || !wire.dead.every(index => Number.isInteger(index) && index >= 0 && index < g.size ** 2) ||
    !Array.isArray(wire.confirmations) || !wire.confirmations.every(color => ['black', 'white'].includes(color)) ||
    !wire.clocks || !Number.isFinite(wire.clocks.black) || !Number.isFinite(wire.clocks.white) ||
    (wire.clockStarted !== null && !Number.isFinite(wire.clockStarted))) return null
  const board = decodeBoard(g.board, g.size ** 2)
  if (!board) return null
  const moves: Move[] = []
  for (const move of g.moves) {
    if (!move || !['black', 'white'].includes(move.color) || typeof move.pass !== 'boolean' ||
      !Number.isInteger(move.x) || !Number.isInteger(move.y) || !Number.isFinite(move.captured) ||
      !move.previousCaptures || !Number.isFinite(move.previousCaptures.black) || !Number.isFinite(move.previousCaptures.white)) return null
    const previous = decodeBoard(move.board, g.size ** 2)
    if (!previous) return null
    moves.push({ ...move, board: previous })
  }
  const positionHashes = [...g.moves.map(move => move.board), g.board]
  return { ...wire, game: { ...g, board, moves, positionHashes } }
}
