import { Chess, DEFAULT_POSITION, validateFen, type Color, type Piece, type PieceSymbol, type Square } from 'chess.js';

export type BoardMap = Partial<Record<Square, Piece>>;

export interface CastlingFlags {
  wK: boolean;
  wQ: boolean;
  bK: boolean;
  bQ: boolean;
}

export interface EditorState {
  board: BoardMap;
  turn: Color;
  castling: CastlingFlags;
}

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS_DESC = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

export function fenToEditorState(fen: string = DEFAULT_POSITION): EditorState {
  const chess = new Chess();
  try {
    chess.load(fen);
  } catch {
    chess.load(DEFAULT_POSITION);
  }

  const board: BoardMap = {};
  for (const r of RANKS_DESC) {
    for (const f of FILES) {
      const sq = `${f}${r}` as Square;
      const p = chess.get(sq);
      if (p) board[sq] = { color: p.color, type: p.type };
    }
  }

  const parts = chess.fen().split(' ');
  const turn: Color = parts[1] === 'b' ? 'b' : 'w';
  const castleStr = parts[2] || '-';

  return {
    board,
    turn,
    castling: sanitizeCastling(board, {
      wK: castleStr.includes('K'),
      wQ: castleStr.includes('Q'),
      bK: castleStr.includes('k'),
      bQ: castleStr.includes('q'),
    }),
  };
}

export function kingsOnlyEditorState(turn: Color = 'w'): EditorState {
  return {
    board: {
      e1: { color: 'w', type: 'k' },
      e8: { color: 'b', type: 'k' },
    },
    turn,
    castling: { wK: false, wQ: false, bK: false, bQ: false },
  };
}

/** Ensures castling rights are only enabled when the respective King & Rook stand on starting squares. */
export function sanitizeCastling(board: BoardMap, flags: CastlingFlags): CastlingFlags {
  const wKingOk = board.e1?.color === 'w' && board.e1?.type === 'k';
  const bKingOk = board.e8?.color === 'b' && board.e8?.type === 'k';
  return {
    wK: flags.wK && wKingOk && board.h1?.color === 'w' && board.h1?.type === 'r',
    wQ: flags.wQ && wKingOk && board.a1?.color === 'w' && board.a1?.type === 'r',
    bK: flags.bK && bKingOk && board.h8?.color === 'b' && board.h8?.type === 'r',
    bQ: flags.bQ && bKingOk && board.a8?.color === 'b' && board.a8?.type === 'r',
  };
}

export function editorStateToFen(state: EditorState): string {
  const rows: string[] = [];
  for (const r of RANKS_DESC) {
    let row = '';
    let empty = 0;
    for (const f of FILES) {
      const sq = `${f}${r}` as Square;
      const p = state.board[sq];
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          row += String(empty);
          empty = 0;
        }
        row += p.color === 'w' ? p.type.toUpperCase() : p.type;
      }
    }
    if (empty > 0) row += String(empty);
    rows.push(row);
  }

  const c = sanitizeCastling(state.board, state.castling);
  const castleStr =
    `${c.wK ? 'K' : ''}${c.wQ ? 'Q' : ''}${c.bK ? 'k' : ''}${c.bQ ? 'q' : ''}` || '-';

  return `${rows.join('/')} ${state.turn} ${castleStr} - 0 1`;
}

export interface EditorValidation {
  ok: boolean;
  fen: string;
  error?: string;
}

export function validateEditorState(state: EditorState): EditorValidation {
  let whiteKings = 0;
  let blackKings = 0;
  let whiteKingSq: Square | null = null;
  let blackKingSq: Square | null = null;

  for (const [sqKey, piece] of Object.entries(state.board) as [Square, Piece | undefined][]) {
    if (!piece) continue;
    if (piece.type === 'k') {
      if (piece.color === 'w') {
        whiteKings++;
        whiteKingSq = sqKey;
      } else {
        blackKings++;
        blackKingSq = sqKey;
      }
    }
    if (piece.type === 'p' && (sqKey.endsWith('1') || sqKey.endsWith('8'))) {
      return {
        ok: false,
        fen: editorStateToFen(state),
        error: `Tốt không được đặt ở hàng 1 hoặc hàng 8 (ô ${sqKey}).`,
      };
    }
  }

  const fen = editorStateToFen(state);

  if (whiteKings !== 1 || blackKings !== 1 || !whiteKingSq || !blackKingSq) {
    return {
      ok: false,
      fen,
      error: `Bàn cờ phải có đúng 1 Vua Trắng và 1 Vua Đen (hiện có ${whiteKings} Vua Trắng, ${blackKings} Vua Đen).`,
    };
  }

  // Kings cannot stand on adjacent squares
  const wf = whiteKingSq.charCodeAt(0);
  const wr = whiteKingSq.charCodeAt(1);
  const bf = blackKingSq.charCodeAt(0);
  const br = blackKingSq.charCodeAt(1);
  if (Math.abs(wf - bf) <= 1 && Math.abs(wr - br) <= 1) {
    return {
      ok: false,
      fen,
      error: 'Hai Vua không được đứng sát cạnh nhau.',
    };
  }

  const fenCheck = validateFen(fen);
  if (!fenCheck.ok) {
    return {
      ok: false,
      fen,
      error: `FEN không hợp lệ: ${fenCheck.error ?? 'Sai cấu trúc'}`,
    };
  }

  try {
    const testGame = new Chess(fen);
    // Side NOT to move cannot already have its king under attack
    const inactiveKingSq = state.turn === 'w' ? blackKingSq : whiteKingSq;
    if (testGame.isAttacked(inactiveKingSq, state.turn)) {
      return {
        ok: false,
        fen,
        error: `Thế cờ không hợp lệ: Vua ${state.turn === 'w' ? 'Đen' : 'Trắng'} đang bị chiếu trong khi tới lượt ${state.turn === 'w' ? 'Trắng' : 'Đen'} đi.`,
      };
    }
  } catch (e) {
    return {
      ok: false,
      fen,
      error: e instanceof Error ? e.message : 'Thế cờ không hợp lệ.',
    };
  }

  return { ok: true, fen };
}

export const EDITOR_PALETTE: { color: Color; type: PieceSymbol; label: string }[] = [
  { color: 'w', type: 'k', label: 'Vua Trắng' },
  { color: 'w', type: 'q', label: 'Hậu Trắng' },
  { color: 'w', type: 'r', label: 'Xe Trắng' },
  { color: 'w', type: 'b', label: 'Tượng Trắng' },
  { color: 'w', type: 'n', label: 'Mã Trắng' },
  { color: 'w', type: 'p', label: 'Tốt Trắng' },
  { color: 'b', type: 'k', label: 'Vua Đen' },
  { color: 'b', type: 'q', label: 'Hậu Đen' },
  { color: 'b', type: 'r', label: 'Xe Đen' },
  { color: 'b', type: 'b', label: 'Tượng Đen' },
  { color: 'b', type: 'n', label: 'Mã Đen' },
  { color: 'b', type: 'p', label: 'Tốt Đen' },
];
