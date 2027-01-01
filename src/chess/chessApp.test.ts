import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Chess, DEFAULT_POSITION } from 'chess.js';
import {
  evalToWhitePercent,
  formatBarEval,
  formatSignedEval,
  parseUciInfoLine,
} from '../engine/uciParser';
import {
  editorStateToFen,
  fenToEditorState,
  kingsOnlyEditorState,
  validateEditorState,
} from './editor';
import { computeMaterial } from './material';

describe('UCI Eval Parser & Eval Bar math', () => {
  it('normalizes centipawn and mate scores to White perspective across turns', () => {
    const wInfo = parseUciInfoLine(
      'info depth 20 seldepth 28 multipv 1 score cp 135 nodes 542000 nps 610000 pv e2e4 e7e5',
      'w'
    );
    expect(wInfo).toEqual({
      cp: 135,
      mate: null,
      depth: 20,
      nps: 610000,
      pv: 'e2e4 e7e5',
    });

    // Black to move with score cp 150 means Black leads by 1.50 -> White is -150 cp
    const bInfo = parseUciInfoLine('info depth 18 score cp 150 pv d7d5', 'b');
    expect(bInfo?.cp).toBe(-150);
    expect(formatSignedEval(bInfo!)).toBe('-1.50');

    // Black to move with score mate -3 means Black gets mated in 3 -> White +M3
    const bMated = parseUciInfoLine('info depth 24 score mate -3 pv d8h4', 'b');
    expect(bMated?.mate).toBe(3);
    expect(evalToWhitePercent(bMated!)).toBe(100);
    expect(formatBarEval(bMated!)).toBe('M3');

    // Aspiration bound lines are ignored so Eval Bar never flickers
    expect(parseUciInfoLine('info depth 18 score cp 90 upperbound pv e2e4', 'w')).toBeNull();
  });
});

describe('Board Editor FEN builder & legality validator', () => {
  it('round-trips standard position and custom endgame with turn choice', () => {
    const start = fenToEditorState(DEFAULT_POSITION);
    const vStart = validateEditorState(start);
    expect(vStart.ok).toBe(true);
    expect(vStart.fen).toBe(DEFAULT_POSITION);

    const endgame = kingsOnlyEditorState('b');
    endgame.board.d7 = { color: 'w', type: 'q' };
    const vEnd = validateEditorState(endgame);
    expect(vEnd.ok).toBe(true);
    expect(editorStateToFen(endgame)).toBe('4k3/3Q4/8/8/8/8/8/4K3 b - - 0 1');
  });

  it('rejects illegal positions (missing king, adjacent kings, pawn on rank 8, opponent in check)', () => {
    const noBlackKing = kingsOnlyEditorState('w');
    delete noBlackKing.board.e8;
    expect(validateEditorState(noBlackKing).ok).toBe(false);

    const adjacentKings = kingsOnlyEditorState('w');
    delete adjacentKings.board.e8;
    adjacentKings.board.e2 = { color: 'b', type: 'k' };
    expect(validateEditorState(adjacentKings).ok).toBe(false);

    const badPawn = kingsOnlyEditorState('w');
    badPawn.board.a8 = { color: 'w', type: 'p' };
    expect(validateEditorState(badPawn).ok).toBe(false);

    // White to move while Black king on e8 is already attacked by White rook on e4
    const opponentAlreadyInCheck = kingsOnlyEditorState('w');
    opponentAlreadyInCheck.board.e4 = { color: 'w', type: 'r' };
    expect(validateEditorState(opponentAlreadyInCheck).ok).toBe(false);
  });
});

describe('Material calculation & Stockfish Full NNUE embedded assets', () => {
  it('calculates captured pieces and point diff accurately', () => {
    const g = new Chess();
    g.move('e4');
    g.move('d5');
    g.move('exd5');
    const mat = computeMaterial(g);
    expect(mat.capturedByWhite).toEqual(['p']);
    expect(mat.diffWhite).toBe(1);
  });

  it('embeds genuine Full NNUE WASM binaries (>90MB each, non-lite) in public/stockfish', () => {
    const sfDir = path.resolve(process.cwd(), 'public', 'stockfish');
    const multiWasm = path.join(sfDir, 'stockfish-19.wasm');
    const singleWasm = path.join(sfDir, 'stockfish-19-single.wasm');
    expect(fs.existsSync(multiWasm)).toBe(true);
    expect(fs.existsSync(singleWasm)).toBe(true);
    expect(fs.statSync(multiWasm).size).toBeGreaterThan(90_000_000);
    expect(fs.statSync(singleWasm).size).toBeGreaterThan(90_000_000);
  });
});
