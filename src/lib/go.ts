export type Color = 'black' | 'white';
export type Cell = Color | null;
export type BoardSize = 9 | 13 | 19;

export interface GameConfig {
  size: BoardSize;
  komi: number;
  komiRule: 'modern' | 'classic' | 'custom';
  colorChoice: 'nigiri' | 'black' | 'white' | 'handicap';
  handicap: number;
  timed: boolean;
  minutes: number;
}

export interface Move {
  color: Color;
  x: number;
  y: number;
  pass: boolean;
  captured: number;
  /** The position before this move, including before a pass. */
  board: Cell[];
  previousCaptures: { black: number; white: number };
}

export interface GoGame {
  size: BoardSize;
  board: Cell[];
  turn: Color;
  moves: Move[];
  captures: { black: number; white: number };
  consecutivePasses: number;
  /** Initial position followed by one position per move, including passes. */
  positionHashes: string[];
  handicap: number;
}

export interface Score {
  black: { stones: number; territory: number; total: number };
  white: { stones: number; territory: number; total: number };
  neutral: number;
  winner: Color | 'draw';
  margin: number;
  ownership: ('black' | 'white' | 'neutral')[];
}

export type PlayResult = { ok: true; game: GoGame } | { ok: false; error: string };

type Ownership = Score['ownership'][number];

export const defaultConfig: GameConfig = {
  size: 19,
  komi: 7.5,
  komiRule: 'modern',
  colorChoice: 'nigiri',
  handicap: 2,
  timed: false,
  minutes: 15,
};

export function opposite(color: Color): Color {
  return color === 'black' ? 'white' : 'black';
}

function neighbors(index: number, size: number): number[] {
  const result: number[] = [];
  const x = index % size;
  const y = Math.floor(index / size);
  if (x > 0) result.push(index - 1);
  if (x < size - 1) result.push(index + 1);
  if (y > 0) result.push(index - size);
  if (y < size - 1) result.push(index + size);
  return result;
}

/** Exact positional encoding: the player to move is deliberately excluded. */
function positionHash(board: Cell[]): string {
  return board.map((cell) => (cell === null ? '.' : cell === 'black' ? 'B' : 'W')).join('');
}

export function groupAt(board: Cell[], size: number, index: number): number[] {
  if (!Number.isInteger(index) || index < 0 || index >= board.length || !board[index]) {
    return [];
  }
  const color = board[index];
  const group = [index];
  const visited = new Set<number>(group);
  for (let cursor = 0; cursor < group.length; cursor += 1) {
    for (const neighbor of neighbors(group[cursor], size)) {
      if (board[neighbor] === color && !visited.has(neighbor)) {
        visited.add(neighbor);
        group.push(neighbor);
      }
    }
  }
  return group;
}

function hasLiberty(board: Cell[], size: number, group: number[]): boolean {
  return group.some((index) => neighbors(index, size).some((neighbor) => board[neighbor] === null));
}

/** Displayed hoshi: five on small boards and nine on a 19-line board. */
export function starPoints(size: BoardSize): [number, number][] {
  const low = size === 9 ? 2 : 3;
  const high = size - 1 - low;
  const middle = (size - 1) / 2;
  if (size !== 19) {
    return [[low, low], [high, low], [middle, middle], [low, high], [high, high]];
  }
  return [low, middle, high].flatMap((y) =>
    [low, middle, high].map((x): [number, number] => [x, y]),
  );
}

function handicapPoints(size: BoardSize, count: number): [number, number][] {
  const low = size === 9 ? 2 : 3;
  const high = size - 1 - low;
  const middle = (size - 1) / 2;
  // Opposite corners first; the fifth, seventh and ninth stones occupy tengen.
  const corners: [number, number][] = [[low, high], [high, low], [high, high], [low, low]];
  if (count <= 4) return corners.slice(0, count);
  const sides: [number, number][] = [[low, middle], [high, middle]];
  if (count === 5) return [...corners, [middle, middle]];
  if (count === 6) return [...corners, ...sides];
  if (count === 7) return [...corners, ...sides, [middle, middle]];
  const edges: [number, number][] = [[middle, low], [middle, high]];
  if (count === 8) return [...corners, ...sides, ...edges];
  return [...corners, ...sides, ...edges, [middle, middle]];
}

export function createGame(config: GameConfig): GoGame {
  const board: Cell[] = Array<Cell>(config.size * config.size).fill(null);
  const handicap = config.colorChoice === 'handicap'
    ? Math.max(2, Math.min(9, Number.isFinite(config.handicap) ? Math.trunc(config.handicap) : 2))
    : 0;
  if (handicap > 0) {
    for (const [x, y] of handicapPoints(config.size, handicap)) {
      board[y * config.size + x] = 'black';
    }
  }
  return {
    size: config.size,
    board,
    turn: handicap > 0 ? 'white' : 'black',
    moves: [],
    captures: { black: 0, white: 0 },
    consecutivePasses: 0,
    positionHashes: [positionHash(board)],
    handicap,
  };
}

export function playMove(game: GoGame, x: number, y: number): PlayResult {
  const { size, turn } = game;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) {
    return { ok: false, error: '落子超出棋盘范围。' };
  }
  const index = y * size + x;
  if (game.board[index] !== null) {
    return { ok: false, error: '此处已有棋子，请选择空位。' };
  }

  const board = game.board.slice();
  board[index] = turn;
  let captured = 0;
  const checked = new Set<number>();
  for (const neighbor of neighbors(index, size)) {
    if (board[neighbor] !== opposite(turn) || checked.has(neighbor)) continue;
    const group = groupAt(board, size, neighbor);
    for (const stone of group) checked.add(stone);
    if (!hasLiberty(board, size, group)) {
      for (const stone of group) board[stone] = null;
      captured += group.length;
    }
  }
  if (!hasLiberty(board, size, groupAt(board, size, index))) {
    return { ok: false, error: '此处落子无气，不能自杀。' };
  }
  const hash = positionHash(board);
  if (game.positionHashes.includes(hash)) {
    return { ok: false, error: '此处落子会重复先前局面，违反超级劫规则。' };
  }

  const move: Move = {
    color: turn,
    x,
    y,
    pass: false,
    captured,
    board: game.board.slice(),
    previousCaptures: { ...game.captures },
  };
  return {
    ok: true,
    game: {
      ...game,
      board,
      turn: opposite(turn),
      moves: [...game.moves, move],
      captures: { ...game.captures, [turn]: game.captures[turn] + captured },
      consecutivePasses: 0,
      positionHashes: [...game.positionHashes, hash],
    },
  };
}

/** Passing is always legal, including when it repeats an earlier position. */
export function passMove(game: GoGame): GoGame {
  const move: Move = {
    color: game.turn,
    x: -1,
    y: -1,
    pass: true,
    captured: 0,
    board: game.board.slice(),
    previousCaptures: { ...game.captures },
  };
  return {
    ...game,
    board: game.board.slice(),
    turn: opposite(game.turn),
    moves: [...game.moves, move],
    captures: { ...game.captures },
    consecutivePasses: game.consecutivePasses + 1,
    positionHashes: [...game.positionHashes, positionHash(game.board)],
  };
}

export function undoMove(game: GoGame): GoGame {
  const last = game.moves[game.moves.length - 1];
  if (!last) return game;
  const moves = game.moves.slice(0, -1);
  let consecutivePasses = 0;
  for (let index = moves.length - 1; index >= 0 && moves[index].pass; index -= 1) {
    consecutivePasses += 1;
  }
  return {
    ...game,
    board: last.board.slice(),
    turn: last.color,
    moves,
    captures: { ...last.previousCaptures },
    consecutivePasses,
    positionHashes: game.positionHashes.slice(0, -1),
  };
}

function scoringBoard(game: GoGame, dead: number[]): Cell[] {
  const board = game.board.slice();
  const removed = new Set<number>();
  // Inspect the original board so selecting any stone removes its whole group.
  for (const index of dead) {
    if (removed.has(index)) continue;
    for (const stone of groupAt(game.board, game.size, index)) {
      removed.add(stone);
      board[stone] = null;
    }
  }
  return board;
}

interface EmptyRegion {
  points: number[];
  borders: Set<Color>;
}

function emptyRegions(board: Cell[], size: number): EmptyRegion[] {
  const regions: EmptyRegion[] = [];
  const visited = new Set<number>();
  for (let start = 0; start < board.length; start += 1) {
    if (board[start] !== null || visited.has(start)) continue;
    const points = [start];
    const borders = new Set<Color>();
    visited.add(start);
    for (let cursor = 0; cursor < points.length; cursor += 1) {
      for (const neighbor of neighbors(points[cursor], size)) {
        const cell = board[neighbor];
        if (cell !== null) {
          borders.add(cell);
        } else if (!visited.has(neighbor)) {
          visited.add(neighbor);
          points.push(neighbor);
        }
      }
    }
    regions.push({ points, borders });
  }
  return regions;
}

function finishScore(board: Cell[], ownership: Ownership[], komi: number): Score {
  const black = { stones: 0, territory: 0, total: 0 };
  const white = { stones: 0, territory: 0, total: 0 };
  let neutral = 0;
  for (let index = 0; index < board.length; index += 1) {
    const cell = board[index];
    if (cell === 'black') black.stones += 1;
    else if (cell === 'white') white.stones += 1;
    else if (ownership[index] === 'black') black.territory += 1;
    else if (ownership[index] === 'white') white.territory += 1;
    else neutral += 1;
  }
  black.total = black.stones + black.territory;
  white.total = white.stones + white.territory + komi;
  const difference = black.total - white.total;
  const draw = Math.abs(difference) < 1e-9;
  return {
    black,
    white,
    neutral,
    winner: draw ? 'draw' : difference > 0 ? 'black' : 'white',
    margin: draw ? 0 : Math.abs(difference),
    ownership,
  };
}

/**
 * Chinese area scoring for an agreed final position. Stones plus empty regions
 * bordered by exactly one color count; prisoners are not added a second time.
 * Life and death must be agreed by the players through `dead` (stone indices).
 */
export function scorePosition(game: GoGame, komi: number, dead: number[] = []): Score {
  const board = scoringBoard(game, dead);
  const ownership: Ownership[] = board.map((cell) => cell ?? 'neutral');
  for (const { points, borders } of emptyRegions(board, game.size)) {
    if (borders.size !== 1) continue;
    const color = borders.values().next().value as Color;
    for (const index of points) ownership[index] = color;
  }
  return finishScore(board, ownership, komi);
}

/** Distance through empty intersections; opposing stones act as barriers. */
function distances(board: Cell[], size: number, color: Color): number[] {
  const result = Array<number>(board.length).fill(Infinity);
  const queue: number[] = [];
  for (let index = 0; index < board.length; index += 1) {
    if (board[index] === color) {
      result[index] = 0;
      queue.push(index);
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const index = queue[cursor];
    for (const neighbor of neighbors(index, size)) {
      if (board[neighbor] === null && result[neighbor] > result[index] + 1) {
        result[neighbor] = result[index] + 1;
        queue.push(neighbor);
      }
    }
  }
  return result;
}

function hasLocalSupport(board: Cell[], size: number, index: number, color: Color): boolean {
  const x = index % size;
  const y = Math.floor(index / size);
  let support = 0;
  for (let dy = -3; dy <= 3; dy += 1) {
    for (let dx = -3; dx <= 3; dx += 1) {
      const nx = x + dx;
      const ny = y + dy;
      if (Math.abs(dx) + Math.abs(dy) > 3 || nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      if (board[ny * size + nx] === color && ++support >= 2) return true;
    }
  }
  return false;
}

/**
 * Conservative visual estimate, NOT an AI or a life-and-death solver. It cannot
 * reliably identify dead groups, seki, invasions or the eventual final score.
 * Small single-color enclosures are counted directly. Elsewhere a point needs
 * two nearby supporting stones, distance <= 2, and a lead of >= 2 over the other
 * color. Uncertain points remain neutral; one opening stone cannot claim the
 * rest of an otherwise empty board. Explicit `dead` still removes whole groups.
 */
export function estimateScore(game: GoGame, komi: number, dead: number[] = []): Score {
  const board = scoringBoard(game, dead);
  const ownership: Ownership[] = board.map((cell) => cell ?? 'neutral');
  const blackDistance = distances(board, game.size, 'black');
  const whiteDistance = distances(board, game.size, 'white');
  for (const { points, borders } of emptyRegions(board, game.size)) {
    if (borders.size === 1 && points.length <= game.size) {
      const color = borders.values().next().value as Color;
      for (const index of points) ownership[index] = color;
      continue;
    }
    for (const index of points) {
      if (blackDistance[index] <= 2 && blackDistance[index] + 2 <= whiteDistance[index]
          && hasLocalSupport(board, game.size, index, 'black')) {
        ownership[index] = 'black';
      } else if (whiteDistance[index] <= 2 && whiteDistance[index] + 2 <= blackDistance[index]
          && hasLocalSupport(board, game.size, index, 'white')) {
        ownership[index] = 'white';
      }
    }
  }
  return finishScore(board, ownership, komi);
}

export function formatCoordinate(x: number, y: number, size: BoardSize): string {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= size || y >= size) return '';
  return `${'ABCDEFGHJKLMNOPQRST'[x]}${size - y}`;
}

function sgfEscape(value: string): string {
  // PB, PW and RE are SimpleText: normalize line breaks into spaces.
  return value.replace(/\\/g, '\\\\').replace(/\]/g, '\\]').replace(/\r\n?|\n/g, ' ');
}

function sgfCoordinate(x: number, y: number): string {
  return String.fromCharCode(97 + x, 97 + y);
}

export function toSgf(
  game: GoGame,
  config: GameConfig,
  players: { black: string; white: string } = { black: '黑方', white: '白方' },
  result?: string,
): string {
  let sgf = `(;GM[1]FF[4]CA[UTF-8]SZ[${game.size}]KM[${config.komi}]RU[Chinese]`;
  sgf += `PB[${sgfEscape(players.black)}]PW[${sgfEscape(players.white)}]`;
  if (game.handicap > 0) {
    const initialBoard = game.moves[0]?.board ?? game.board;
    const setup = initialBoard.flatMap((cell, index) => cell === 'black'
      ? [`[${sgfCoordinate(index % game.size, Math.floor(index / game.size))}]`]
      : []);
    sgf += `HA[${game.handicap}]AB${setup.join('')}PL[W]`;
  }
  if (result !== undefined) sgf += `RE[${sgfEscape(result)}]`;
  for (const move of game.moves) {
    sgf += `;${move.color === 'black' ? 'B' : 'W'}[${move.pass ? '' : sgfCoordinate(move.x, move.y)}]`;
  }
  return `${sgf})`;
}
