import type { Color } from 'chess.js';

export interface EvalScore {
  /** Centipawns from White's perspective (+ = White better, - = Black better) */
  cp: number | null;
  /** Forced mate plies/moves from White's perspective (+ = White mates, - = Black mates) */
  mate: number | null;
  depth: number;
  nps?: number;
  pv?: string;
}

export const INITIAL_EVAL: EvalScore = {
  cp: 20,
  mate: null,
  depth: 0,
};

export function parseUciInfoLine(line: string, sideToMove: Color): EvalScore | null {
  if (!line.startsWith('info ')) return null;
  if (line.includes('upperbound') || line.includes('lowerbound')) return null;

  const depthMatch = /\bdepth\s+(\d+)/.exec(line);
  const scoreMatch = /\bscore\s+(cp|mate)\s+(-?\d+)/.exec(line);
  if (!depthMatch || !scoreMatch) return null;

  const depth = Number(depthMatch[1]);
  const kind = scoreMatch[1];
  const raw = Number(scoreMatch[2]);
  const sign = sideToMove === 'w' ? 1 : -1;

  const npsMatch = /\bnps\s+(\d+)/.exec(line);
  const pvMatch = /\bpv\s+(.+)$/.exec(line);

  if (kind === 'mate') {
    // raw === 0 means sideToMove is currently checkmated
    const whiteMate = raw === 0 ? (sideToMove === 'w' ? -1 : 1) * 0 : raw * sign;
    return {
      cp: null,
      mate: raw === 0 ? (sideToMove === 'w' ? -999 : 999) : whiteMate,
      depth,
      nps: npsMatch ? Number(npsMatch[1]) : undefined,
      pv: pvMatch ? pvMatch[1].trim() : undefined,
    };
  }

  return {
    cp: raw * sign,
    mate: null,
    depth,
    nps: npsMatch ? Number(npsMatch[1]) : undefined,
    pv: pvMatch ? pvMatch[1].trim() : undefined,
  };
}

/** Converts normalized White-perspective score into White bar fill percentage (0..100). */
export function evalToWhitePercent(score: EvalScore): number {
  if (score.mate !== null) {
    return score.mate > 0 ? 100 : 0;
  }
  const cp = score.cp ?? 0;
  // Official Stockfish/Lichess win-probability curve, clamped 4..96 so non-mate stays readable
  const pct = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
  return Math.max(4, Math.min(96, pct));
}

/** Compact label shown inside the narrow vertical Eval Bar (Chess.com style). */
export function formatBarEval(score: EvalScore): string {
  if (score.mate !== null) {
    const moves = Math.abs(score.mate);
    return moves >= 999 ? '#' : `M${moves}`;
  }
  const pawns = Math.abs(score.cp ?? 0) / 100;
  return pawns >= 10 ? pawns.toFixed(0) : pawns.toFixed(1);
}

/** Signed label shown in engine info badge (+1.25, -0.40, +M3, -M2). */
export function formatSignedEval(score: EvalScore): string {
  if (score.mate !== null) {
    if (Math.abs(score.mate) >= 999) return score.mate > 0 ? '1-0' : '0-1';
    return `${score.mate > 0 ? '+' : '-'}M${Math.abs(score.mate)}`;
  }
  const cp = score.cp ?? 0;
  const sign = cp > 0 ? '+' : '';
  return `${sign}${(cp / 100).toFixed(2)}`;
}
