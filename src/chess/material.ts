import type { Chess, Color, PieceSymbol, Square } from 'chess.js';

const INITIAL_COUNTS: Record<PieceSymbol, number> = {
  p: 8,
  n: 2,
  b: 2,
  r: 2,
  q: 1,
  k: 1,
};

const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const ORDER: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];

export interface MaterialSummary {
  /** Black pieces captured by White */
  capturedByWhite: PieceSymbol[];
  /** White pieces captured by Black */
  capturedByBlack: PieceSymbol[];
  /** Positive = White ahead in material, negative = Black ahead */
  diffWhite: number;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;

export function computeMaterial(chess: Chess): MaterialSummary {
  const onBoard: Record<Color, Record<PieceSymbol, number>> = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
    b: { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 },
  };

  let whitePts = 0;
  let blackPts = 0;

  for (const r of RANKS) {
    for (const f of FILES) {
      const p = chess.get(`${f}${r}` as Square);
      if (!p) continue;
      onBoard[p.color][p.type]++;
      if (p.color === 'w') whitePts += PIECE_VALUE[p.type];
      else blackPts += PIECE_VALUE[p.type];
    }
  }

  const capturedByWhite: PieceSymbol[] = [];
  const capturedByBlack: PieceSymbol[] = [];

  for (const t of ORDER) {
    const missingBlack = Math.max(0, INITIAL_COUNTS[t] - onBoard.b[t]);
    for (let i = 0; i < missingBlack; i++) capturedByWhite.push(t);

    const missingWhite = Math.max(0, INITIAL_COUNTS[t] - onBoard.w[t]);
    for (let i = 0; i < missingWhite; i++) capturedByBlack.push(t);
  }

  return {
    capturedByWhite,
    capturedByBlack,
    diffWhite: whitePts - blackPts,
  };
}
