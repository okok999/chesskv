import './style.css';
import {
  Chess,
  DEFAULT_POSITION,
  type Color,
  type Move,
  type Piece,
  type PieceSymbol,
  type Square,
} from 'chess.js';
import {
  StockfishClient,
  STRENGTH_PRESETS,
  getHardwareThreads,
  type BotStrengthConfig,
  type EngineRuntimeMode,
  type StrengthPresetId,
} from './engine/stockfishClient';
import {
  INITIAL_EVAL,
  evalToWhitePercent,
  formatBarEval,
  formatSignedEval,
  type EvalScore,
} from './engine/uciParser';
import {
  EDITOR_PALETTE,
  fenToEditorState,
  kingsOnlyEditorState,
  sanitizeCastling,
  validateEditorState,
  type EditorState,
} from './chess/editor';
import { computeMaterial } from './chess/material';

type GameMode = 'bot' | 'pvp';
type PlayerSidePref = 'w' | 'b' | 'random';
type EditorTool = 'move' | 'trash' | { color: Color; type: PieceSymbol };

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS_DESC = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;
const PROMOTION_PIECES: PieceSymbol[] = ['q', 'n', 'r', 'b'];

// --- Application State ---
const game = new Chess();
let startFen = DEFAULT_POSITION;
let gameMode: GameMode = 'bot';
let playerSidePref: PlayerSidePref = 'w';
let humanColor: Color = 'w';
let boardOrientation: Color = 'w';
let autoFlipPvp = false;
let showEvalBar = true;
let darkMode = true;
let resignedBy: Color | null = null;

// Interactive play state
let selectedSquare: Square | null = null;
let legalMovesFromSelected: Move[] = [];
let lastMove: { from: Square; to: Square } | null = null;
let pendingPromotion: { from: Square; to: Square; color: Color } | null = null;

// Engine state
let engineMode: EngineRuntimeMode = 'loading';
let engineStatusText = 'Đang khởi động Stockfish 19 Full NNUE...';
let engineLoadPct = 0;
let isBotThinking = false;
let currentEval: EvalScore = { ...INITIAL_EVAL };

const hwThreads = getHardwareThreads();
let botConfig: BotStrengthConfig = {
  ...STRENGTH_PRESETS.club,
  hashMb: 64,
  threads: Math.min(2, hwThreads),
};

// Board Editor state
let isEditorOpen = false;
let editorState: EditorState = fenToEditorState(DEFAULT_POSITION);
let editorTool: EditorTool = 'move';
let editorFenInputMsg = '';

// Pointer drag state (unified touch & mouse)
interface DragSession {
  pointerId: number;
  pointerType: string;
  sourceSquare: Square;
  piece: Piece;
  startX: number;
  startY: number;
  hasMoved: boolean;
  wasAlreadySelected: boolean;
  hoverSquare: Square | null;
  ghostEl: HTMLImageElement | null;
  squareSize: number;
}
let activeDrag: DragSession | null = null;

function pieceAssetUrl(color: Color, type: PieceSymbol): string {
  return `./pieces/${color}${type.toUpperCase()}.svg`;
}

// --- Stockfish Engine Instance ---
const engine = new StockfishClient({
  onStatusChange: (mode, detail) => {
    engineMode = mode;
    engineStatusText = detail;
    if (mode === 'single-thread') {
      botConfig.threads = 1;
    }
    renderStatusHeader();
    renderSettingsPanel();
    if (mode === 'multi-thread' || mode === 'single-thread') {
      scheduleEngineWork();
    }
  },
  onLoadProgress: (pct) => {
    engineLoadPct = pct;
    renderStatusHeader();
  },
  onEval: (score, forFen) => {
    if (!isEditorOpen && forFen === game.fen()) {
      currentEval = score;
      renderEvalBar();
      renderStatusHeader();
    }
  },
});

// --- Helpers ---
function isSquareLight(sq: Square): boolean {
  const fileIdx = sq.charCodeAt(0) - 97;
  const rankIdx = Number(sq[1]) - 1;
  return (fileIdx + rankIdx) % 2 !== 0;
}

function getOrderedSquares(orientation: Color): Square[] {
  const ranks = orientation === 'w' ? RANKS_DESC : [...RANKS_DESC].reverse();
  const files = orientation === 'w' ? FILES : [...FILES].reverse();
  const list: Square[] = [];
  for (const r of ranks) {
    for (const f of files) {
      list.push(`${f}${r}` as Square);
    }
  }
  return list;
}

function squareFromClientPoint(boardEl: HTMLElement, clientX: number, clientY: number): Square | null {
  const rect = boardEl.getBoundingClientRect();
  if (
    clientX < rect.left ||
    clientX >= rect.right ||
    clientY < rect.top ||
    clientY >= rect.bottom
  ) {
    return null;
  }
  const col = Math.min(7, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 8)));
  const row = Math.min(7, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 8)));
  const file = boardOrientation === 'w' ? FILES[col] : FILES[7 - col];
  const rank = boardOrientation === 'w' ? RANKS_DESC[row] : RANKS_DESC[7 - row];
  return `${file}${rank}` as Square;
}

function canHumanMovePieceAt(sq: Square): boolean {
  if (isEditorOpen || pendingPromotion || resignedBy || game.isGameOver()) return false;
  const p = game.get(sq);
  if (!p || p.color !== game.turn()) return false;
  if (gameMode === 'bot' && p.color !== humanColor) return false;
  return true;
}

function getGameResultText(): string | null {
  if (resignedBy) {
    return resignedBy === 'w'
      ? 'Trắng đầu hàng • Đen thắng (0-1)'
      : 'Đen đầu hàng • Trắng thắng (1-0)';
  }
  if (game.isCheckmate()) {
    return game.turn() === 'w'
      ? 'Chiếu hết! Đen thắng (0-1)'
      : 'Chiếu hết! Trắng thắng (1-0)';
  }
  if (game.isStalemate()) return 'Hòa cờ (Hết nước đi / Stalemate)';
  if (game.isThreefoldRepetition()) return 'Hòa cờ (Lặp lại thế cờ 3 lần)';
  if (game.isInsufficientMaterial()) return 'Hòa cờ (Không đủ lực lượng chiếu hết)';
  if (game.isDrawByFiftyMoves()) return 'Hòa cờ (Luật 50 nước đi)';
  if (game.isDraw()) return 'Hòa cờ (1/2 - 1/2)';
  return null;
}

function selectSquare(sq: Square | null): void {
  selectedSquare = sq;
  legalMovesFromSelected = sq ? game.moves({ square: sq, verbose: true }) : [];
}

function tryPlayMove(from: Square, to: Square, promotion?: PieceSymbol): boolean {
  const candidates = game
    .moves({ square: from, verbose: true })
    .filter((m) => m.to === to);
  if (candidates.length === 0) return false;

  const needsPromotion = candidates.some((m) => m.isPromotion());
  if (needsPromotion && !promotion) {
    pendingPromotion = { from, to, color: game.turn() };
    renderBoardArea();
    return true;
  }

  const move = game.move({ from, to, promotion: promotion ?? 'q' });
  if (!move) return false;

  pendingPromotion = null;
  lastMove = { from: move.from, to: move.to };
  selectSquare(null);

  if (gameMode === 'pvp' && autoFlipPvp && !game.isGameOver()) {
    boardOrientation = game.turn();
  }

  renderAll();
  scheduleEngineWork();
  return true;
}

function scheduleEngineWork(): void {
  if (isEditorOpen) {
    isBotThinking = false;
    engine.cancelCurrentSearch();
    return;
  }

  if (resignedBy || game.isGameOver()) {
    isBotThinking = false;
    engine.cancelCurrentSearch();
    if (game.isCheckmate()) {
      currentEval = {
        cp: null,
        mate: game.turn() === 'w' ? -999 : 999,
        depth: currentEval.depth,
      };
    } else if (game.isDraw() || game.isStalemate()) {
      currentEval = { cp: 0, mate: null, depth: currentEval.depth };
    }
    renderEvalBar();
    renderStatusHeader();
    return;
  }

  const fen = game.fen();
  const sideToMove = game.turn();
  const botShouldMove = gameMode === 'bot' && sideToMove !== humanColor;

  if (botShouldMove) {
    isBotThinking = true;
    renderStatusHeader();
    engine.requestSearch({
      fen,
      sideToMove,
      isBotMove: true,
      config: { ...botConfig },
      onBestMove: (uciMove, searchedFen) => {
        if (isEditorOpen || resignedBy || game.fen() !== searchedFen) return;
        isBotThinking = false;
        const from = uciMove.slice(0, 2) as Square;
        const to = uciMove.slice(2, 4) as Square;
        const promo = uciMove[4] as PieceSymbol | undefined;
        try {
          const m = game.move({ from, to, promotion: promo });
          if (m) {
            lastMove = { from: m.from, to: m.to };
            selectSquare(null);
          }
        } catch (err) {
          console.error('[Chess] Invalid engine move:', uciMove, err);
        }
        renderAll();
        scheduleEngineWork();
      },
    });
  } else {
    isBotThinking = false;
    renderStatusHeader();
    if (showEvalBar) {
      engine.requestSearch({
        fen,
        sideToMove,
        isBotMove: false,
        config: { ...botConfig },
      });
    } else {
      engine.cancelCurrentSearch();
    }
  }
}

function startNewGame(customFen: string = DEFAULT_POSITION, forceMode?: GameMode): void {
  if (forceMode) gameMode = forceMode;
  isEditorOpen = false;
  resignedBy = null;
  pendingPromotion = null;
  lastMove = null;
  selectSquare(null);

  startFen = customFen;
  game.load(customFen);

  if (gameMode === 'bot') {
    if (playerSidePref === 'random') {
      humanColor = Math.random() < 0.5 ? 'w' : 'b';
    } else {
      humanColor = playerSidePref;
    }
    boardOrientation = humanColor;
  } else {
    boardOrientation = game.turn();
  }

  currentEval = { ...INITIAL_EVAL };
  isBotThinking = false;
  engine.requestNewGame();
  renderAll();
  scheduleEngineWork();
}

function handleUndo(): void {
  if (isEditorOpen || game.history().length === 0) return;
  resignedBy = null;
  pendingPromotion = null;
  engine.cancelCurrentSearch();
  isBotThinking = false;

  if (gameMode === 'bot') {
    // Undo back to human's turn
    game.undo();
    if (game.turn() !== humanColor && game.history().length > 0) {
      game.undo();
    }
  } else {
    game.undo();
    if (autoFlipPvp) boardOrientation = game.turn();
  }

  const hist = game.history({ verbose: true });
  const prev = hist[hist.length - 1];
  lastMove = prev ? { from: prev.from, to: prev.to } : null;
  selectSquare(null);
  renderAll();
  scheduleEngineWork();
}

function openBoardEditor(): void {
  engine.cancelCurrentSearch();
  isBotThinking = false;
  pendingPromotion = null;
  selectSquare(null);
  editorState = fenToEditorState(game.fen());
  editorTool = 'move';
  editorFenInputMsg = '';
  isEditorOpen = true;
  renderAll();
}

function closeBoardEditor(): void {
  isEditorOpen = false;
  renderAll();
  scheduleEngineWork();
}

// --- DOM Root Structure ---
const appRoot = document.querySelector<HTMLDivElement>('#app')!;
appRoot.innerHTML = `
  <div class="safe-shell min-h-screen flex flex-col max-w-6xl mx-auto gap-2.5">
    <!-- Top Header -->
    <header id="top-header" class="panel-card rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2"></header>

    <!-- Main Layout: Board column + Controls column -->
    <main class="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
      <!-- Left: Players + Eval Bar + Chessboard -->
      <section class="lg:col-span-7 flex flex-col items-center w-full">
        <div class="w-full max-w-[540px] flex flex-col gap-1.5">
          <div id="top-player-bar" class="panel-card rounded-md px-3 py-1.5 flex items-center justify-between"></div>

          <div class="flex items-stretch gap-1.5 sm:gap-2 w-full">
            <div id="eval-bar-slot" class="flex"></div>
            <div class="relative flex-1 aspect-square">
              <div id="chess-board" class="chess-board" role="grid" aria-label="Bàn cờ vua"></div>
              <div id="board-overlay"></div>
            </div>
          </div>

          <div id="bottom-player-bar" class="panel-card rounded-md px-3 py-1.5 flex items-center justify-between"></div>

          <!-- Quick Action Toolbar directly below board for thumb ergonomics -->
          <div id="quick-toolbar" class="panel-card rounded-md p-1.5 grid grid-cols-5 gap-1.5"></div>
        </div>
      </section>

      <!-- Right: Dynamic Side Panel (Game Settings + Move List OR Board Editor) -->
      <aside id="side-panel" class="lg:col-span-5 w-full max-w-[540px] lg:max-w-none mx-auto flex flex-col gap-2.5"></aside>
    </main>
  </div>
`;

const headerEl = document.getElementById('top-header')!;
const topPlayerEl = document.getElementById('top-player-bar')!;
const bottomPlayerEl = document.getElementById('bottom-player-bar')!;
const evalSlotEl = document.getElementById('eval-bar-slot')!;
const boardEl = document.getElementById('chess-board')!;
const overlayEl = document.getElementById('board-overlay')!;
const toolbarEl = document.getElementById('quick-toolbar')!;
const sidePanelEl = document.getElementById('side-panel')!;

// --- Render Functions ---
function renderTheme(): void {
  document.documentElement.classList.toggle('dark', darkMode);
  document.documentElement.classList.toggle('light', !darkMode);
}

function renderStatusHeader(): void {
  const badgeColor =
    engineMode === 'multi-thread'
      ? 'bg-[#81b64c]/20 text-[#9ad05c] border-[#81b64c]/40'
      : engineMode === 'single-thread'
        ? 'bg-sky-500/15 text-sky-400 border-sky-500/35'
        : engineMode === 'error'
          ? 'bg-red-500/20 text-red-400 border-red-500/40'
          : 'bg-amber-500/15 text-amber-300 border-amber-500/35';

  const engineBadgeLabel =
    engineMode === 'multi-thread'
      ? 'SF19 Full NNUE • Multi-thread'
      : engineMode === 'single-thread'
        ? 'SF19 Full NNUE • Single-thread'
        : engineMode === 'error'
          ? 'Lỗi Engine'
          : `Đang nạp NNUE ${engineLoadPct}%`;

  const evalSummary = showEvalBar
    ? `<span class="font-mono text-xs px-2 py-0.5 rounded sub-card" title="Đánh giá Stockfish (góc nhìn Trắng)">Eval: <b>${formatSignedEval(currentEval)}</b>${currentEval.depth > 0 ? ` <span class="opacity-65">d${currentEval.depth}</span>` : ''}</span>`
    : '';

  headerEl.innerHTML = `
    <div class="flex items-center gap-2 min-w-0">
      <div class="w-7 h-7 rounded bg-[#81b64c] flex items-center justify-center text-white font-black text-base shrink-0 shadow-sm">♞</div>
      <div class="min-w-0">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="font-bold text-sm tracking-tight">Stockfish 19 Chess</span>
          <span class="text-[11px] px-1.5 py-0.5 rounded border font-medium ${badgeColor}" title="${engineStatusText}">
            ${engineBadgeLabel}
          </span>
        </div>
      </div>
    </div>

    <div class="flex items-center gap-1.5 flex-wrap">
      ${evalSummary}
      <button
        id="btn-toggle-editor"
        type="button"
        class="text-xs font-semibold px-2.5 py-1.5 rounded border transition cursor-pointer ${
          isEditorOpen
            ? 'bg-amber-500 text-black border-amber-400 font-bold'
            : 'sub-card hover:opacity-90'
        }"
      >
        ${isEditorOpen ? '✕ Đóng Sắp xếp' : '🛠️ Sắp xếp bàn cờ'}
      </button>
      <button
        id="btn-toggle-eval"
        type="button"
        class="text-xs font-semibold px-2 py-1.5 rounded sub-card cursor-pointer hover:opacity-90"
        title="Bật/Tắt thanh đánh giá thế trận (Eval Bar)"
      >
        Eval: ${showEvalBar ? 'Bật' : 'Tắt'}
      </button>
      <button
        id="btn-toggle-theme"
        type="button"
        class="text-xs font-semibold px-2 py-1.5 rounded sub-card cursor-pointer hover:opacity-90"
        title="Chuyển Dark / Light Mode"
      >
        ${darkMode ? '🌙' : '☀️'}
      </button>
    </div>
  `;

  document.getElementById('btn-toggle-editor')?.addEventListener('click', () => {
    if (isEditorOpen) closeBoardEditor();
    else openBoardEditor();
  });

  document.getElementById('btn-toggle-eval')?.addEventListener('click', () => {
    showEvalBar = !showEvalBar;
    renderEvalBar();
    renderStatusHeader();
    if (!isEditorOpen && (!isBotThinking || gameMode === 'pvp')) {
      scheduleEngineWork();
    }
  });

  document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
    darkMode = !darkMode;
    renderTheme();
    renderStatusHeader();
  });
}

function renderEvalBar(): void {
  if (!showEvalBar || isEditorOpen) {
    evalSlotEl.innerHTML = '';
    evalSlotEl.classList.add('hidden');
    return;
  }
  evalSlotEl.classList.remove('hidden');

  const whitePct = evalToWhitePercent(currentEval);
  const blackPct = 100 - whitePct;
  const label = formatBarEval(currentEval);
  const whiteAhead =
    currentEval.mate !== null ? currentEval.mate >= 0 : (currentEval.cp ?? 0) >= 0;

  // Keep White's bar portion aligned with White's side of the oriented board
  const whiteOnBottom = boardOrientation === 'w';
  const topIsWhite = !whiteOnBottom;

  let barEl = evalSlotEl.querySelector<HTMLDivElement>('.eval-bar');
  if (!barEl) {
    evalSlotEl.innerHTML = `
      <div class="eval-bar" aria-label="Thanh đánh giá thế trận">
        <div id="eval-top-seg"></div>
        <div id="eval-bot-seg"></div>
        <div id="eval-label" class="eval-score-tag"></div>
      </div>
    `;
    barEl = evalSlotEl.querySelector<HTMLDivElement>('.eval-bar')!;
  }

  const topSeg = document.getElementById('eval-top-seg')!;
  const botSeg = document.getElementById('eval-bot-seg')!;
  const labelEl = document.getElementById('eval-label')!;

  if (topIsWhite) {
    topSeg.className = 'eval-white-fill';
    topSeg.style.height = `${whitePct}%`;
    botSeg.className = 'eval-black-fill';
    botSeg.style.height = `${blackPct}%`;
  } else {
    topSeg.className = 'eval-black-fill';
    topSeg.style.height = `${blackPct}%`;
    botSeg.className = 'eval-white-fill';
    botSeg.style.height = `${whitePct}%`;
  }

  const placeAtBottom = (whiteAhead && whiteOnBottom) || (!whiteAhead && !whiteOnBottom);
  labelEl.textContent = label;
  labelEl.style.top = placeAtBottom ? 'auto' : '2px';
  labelEl.style.bottom = placeAtBottom ? '2px' : 'auto';
  labelEl.style.color = whiteAhead ? '#262421' : '#f3f3f3';
}

function renderPlayerBars(): void {
  if (isEditorOpen) {
    const v = validateEditorState(editorState);
    topPlayerEl.innerHTML = `
      <div class="flex items-center gap-2 text-xs font-semibold text-amber-400">
        <span>🛠️ CHẾ ĐỘ SẮP XẾP BÀN CỜ</span>
      </div>
      <div class="text-xs opacity-80">Lượt đi trước: <b>${editorState.turn === 'w' ? 'Trắng' : 'Đen'}</b></div>
    `;
    bottomPlayerEl.innerHTML = `
      <div class="text-xs truncate ${v.ok ? 'text-[#9ad05c]' : 'text-red-400'}">
        ${v.ok ? '✓ Thế cờ hợp lệ — sẵn sàng bắt đầu ván đấu' : `⚠ ${v.error}`}
      </div>
    `;
    return;
  }

  const mat = computeMaterial(game);
  const topColor: Color = boardOrientation === 'w' ? 'b' : 'w';
  const bottomColor: Color = boardOrientation;

  const buildBar = (side: Color): string => {
    const isBotSide = gameMode === 'bot' && side !== humanColor;
    const presetLabel =
      botConfig.preset === 'custom'
        ? botConfig.limitStrength
          ? `Custom ${botConfig.elo} Elo`
          : `Skill ${botConfig.skillLevel}`
        : STRENGTH_PRESETS[botConfig.preset].label;

    const name = isBotSide
      ? `Stockfish 19 (${presetLabel})`
      : gameMode === 'pvp'
        ? side === 'w'
          ? 'Người chơi 1 (Trắng)'
          : 'Người chơi 2 (Đen)'
        : `Bạn (${side === 'w' ? 'Trắng' : 'Đen'})`;

    const avatarBg = side === 'w' ? 'bg-[#eeeed2] text-[#262421]' : 'bg-[#1a1917] text-white border border-[#4a4743]';
    const isTurn = !resignedBy && !game.isGameOver() && game.turn() === side;

    const captured = side === 'w' ? mat.capturedByWhite : mat.capturedByBlack;
    const capturedColor: Color = side === 'w' ? 'b' : 'w';
    const adv = side === 'w' ? mat.diffWhite : -mat.diffWhite;

    const capIcons = captured
      .map(
        (p) =>
          `<img src="${pieceAssetUrl(capturedColor, p)}" alt="${p}" class="w-3.5 h-3.5 -ml-1 first:ml-0 inline-block opacity-90" />`
      )
      .join('');

    return `
      <div class="flex items-center gap-2 min-w-0">
        <div class="w-7 h-7 rounded flex items-center justify-center font-bold text-xs shrink-0 ${avatarBg}">
          ${isBotSide ? '🤖' : side === 'w' ? '♔' : '♚'}
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-1.5">
            <span class="font-semibold text-xs sm:text-sm truncate">${name}</span>
            ${
              isTurn
                ? `<span class="inline-block w-2 h-2 rounded-full bg-[#81b64c] animate-pulse" title="Đang tới lượt"></span>`
                : ''
            }
            ${
              isBotSide && isBotThinking
                ? `<span class="text-[11px] text-[#9ad05c] font-medium">Đang tính...</span>`
                : ''
            }
          </div>
          <div class="flex items-center gap-1 min-h-[14px]">
            <div class="flex items-center pl-1">${capIcons}</div>
            ${adv > 0 ? `<span class="text-[11px] font-semibold opacity-75">+${adv}</span>` : ''}
          </div>
        </div>
      </div>
      <div class="text-[11px] font-mono opacity-75 shrink-0">
        ${side === 'w' ? 'TRẮNG' : 'ĐEN'}
      </div>
    `;
  };

  topPlayerEl.innerHTML = buildBar(topColor);
  bottomPlayerEl.innerHTML = buildBar(bottomColor);
}

function renderBoardArea(): void {
  const squares = getOrderedSquares(boardOrientation);
  const legalTargets = new Map<Square, Move>();
  if (!isEditorOpen) {
    for (const m of legalMovesFromSelected) {
      if (!legalTargets.has(m.to)) legalTargets.set(m.to, m);
    }
  }

  let checkSquare: Square | null = null;
  if (!isEditorOpen && game.inCheck()) {
    const kings = game.findPiece({ type: 'k', color: game.turn() });
    if (kings.length > 0) checkSquare = kings[0];
  }

  const leftEdgeFile = boardOrientation === 'w' ? 'a' : 'h';
  const bottomEdgeRank = boardOrientation === 'w' ? '1' : '8';

  boardEl.classList.toggle('ring-2', isEditorOpen);
  boardEl.classList.toggle('ring-amber-400', isEditorOpen);

  boardEl.innerHTML = squares
    .map((sq) => {
      const light = isSquareLight(sq);
      const piece = isEditorOpen ? editorState.board[sq] : game.get(sq);
      const isHighlighted =
        !isEditorOpen &&
        (selectedSquare === sq || lastMove?.from === sq || lastMove?.to === sq);
      const isCheck = checkSquare === sq;
      const legalMove = legalTargets.get(sq);
      const isCaptureTarget = Boolean(
        legalMove && (legalMove.isCapture() || legalMove.isEnPassant())
      );
      const isDragSource = Boolean(
        activeDrag && activeDrag.hasMoved && activeDrag.sourceSquare === sq
      );
      const isDragHover = Boolean(
        activeDrag && activeDrag.hasMoved && activeDrag.hoverSquare === sq
      );

      const classes = [
        'chess-sq',
        light ? 'light' : 'dark',
        isHighlighted ? 'hl' : '',
        isCheck ? 'in-check' : '',
        isDragHover ? 'drag-hover' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const rankCoord = sq[0] === leftEdgeFile ? `<span class="coord-rank">${sq[1]}</span>` : '';
      const fileCoord = sq[1] === bottomEdgeRank ? `<span class="coord-file">${sq[0]}</span>` : '';

      const pieceHtml = piece
        ? `<img src="${pieceAssetUrl(piece.color, piece.type)}" alt="${piece.color}${piece.type}" draggable="false" class="piece-img ${isDragSource ? 'dragging-source' : ''}" />`
        : '';

      const moveHintHtml = legalMove
        ? isCaptureTarget || piece
          ? '<span class="legal-ring"></span>'
          : '<span class="legal-dot"></span>'
        : '';

      return `<div class="${classes}" data-sq="${sq}" role="gridcell" aria-label="${sq}">${rankCoord}${fileCoord}${pieceHtml}${moveHintHtml}</div>`;
    })
    .join('');

  renderBoardOverlay();
}

function renderBoardOverlay(): void {
  if (!isEditorOpen && pendingPromotion) {
    const { color } = pendingPromotion;
    overlayEl.innerHTML = `
      <div class="absolute inset-0 bg-black/60 flex items-center justify-center z-30 p-4 rounded">
        <div class="panel-card rounded-xl p-4 shadow-2xl flex flex-col items-center gap-3">
          <div class="text-sm font-bold">Chọn quân phong cấp</div>
          <div class="grid grid-cols-4 gap-2">
            ${PROMOTION_PIECES.map(
              (p) => `
                <button
                  type="button"
                  data-promo="${p}"
                  class="w-14 h-14 sm:w-16 sm:h-16 rounded-lg bg-[#eeeed2] hover:bg-[#f7f769] flex items-center justify-center shadow cursor-pointer transition"
                >
                  <img src="${pieceAssetUrl(color, p)}" alt="${p}" class="w-12 h-12" />
                </button>
              `
            ).join('')}
          </div>
          <button id="btn-cancel-promo" type="button" class="text-xs opacity-75 hover:opacity-100 cursor-pointer">
            Hủy nước đi
          </button>
        </div>
      </div>
    `;

    overlayEl.querySelectorAll<HTMLButtonElement>('[data-promo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!pendingPromotion) return;
        const p = btn.dataset.promo as PieceSymbol;
        const { from, to } = pendingPromotion;
        tryPlayMove(from, to, p);
      });
    });

    document.getElementById('btn-cancel-promo')?.addEventListener('click', () => {
      pendingPromotion = null;
      renderBoardOverlay();
    });
    return;
  }

  const resultText = !isEditorOpen ? getGameResultText() : null;
  if (resultText) {
    overlayEl.innerHTML = `
      <div class="absolute inset-x-3 bottom-3 bg-[#262421]/95 text-white border border-[#81b64c]/60 rounded-lg px-3.5 py-2.5 shadow-2xl z-20 flex items-center justify-between gap-2">
        <div class="text-xs sm:text-sm font-bold">${resultText}</div>
        <button id="btn-rematch-overlay" type="button" class="btn-chess-green text-xs px-3 py-1.5 rounded cursor-pointer shrink-0">
          Ván mới
        </button>
      </div>
    `;
    document.getElementById('btn-rematch-overlay')?.addEventListener('click', () => {
      startNewGame(startFen);
    });
    return;
  }

  overlayEl.innerHTML = '';
}

function renderQuickToolbar(): void {
  const canUndo = !isEditorOpen && game.history().length > 0;
  const canResign = !isEditorOpen && !resignedBy && !game.isGameOver() && game.history().length > 0;

  toolbarEl.innerHTML = `
    <button id="tb-new" type="button" class="btn-chess-green rounded py-2 text-xs cursor-pointer flex flex-col items-center justify-center leading-tight">
      <span>＋ Ván mới</span>
    </button>
    <button id="tb-undo" type="button" ${canUndo ? '' : 'disabled'} class="sub-card rounded py-2 text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
      ↩ Lùi nước
    </button>
    <button id="tb-flip" type="button" class="sub-card rounded py-2 text-xs font-semibold cursor-pointer">
      ⇅ Xoay bàn
    </button>
    <button id="tb-editor" type="button" class="sub-card rounded py-2 text-xs font-semibold cursor-pointer ${isEditorOpen ? 'ring-1 ring-amber-400 text-amber-400' : ''}">
      🛠️ Sắp cờ
    </button>
    <button id="tb-resign" type="button" ${canResign ? '' : 'disabled'} class="sub-card rounded py-2 text-xs font-semibold text-red-400 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
      🏳 Đầu hàng
    </button>
  `;

  document.getElementById('tb-new')?.addEventListener('click', () => startNewGame(DEFAULT_POSITION));
  document.getElementById('tb-undo')?.addEventListener('click', handleUndo);
  document.getElementById('tb-flip')?.addEventListener('click', () => {
    boardOrientation = boardOrientation === 'w' ? 'b' : 'w';
    renderPlayerBars();
    renderEvalBar();
    renderBoardArea();
  });
  document.getElementById('tb-editor')?.addEventListener('click', () => {
    if (isEditorOpen) closeBoardEditor();
    else openBoardEditor();
  });
  document.getElementById('tb-resign')?.addEventListener('click', () => {
    if (!canResign) return;
    resignedBy = gameMode === 'bot' ? humanColor : game.turn();
    scheduleEngineWork();
    renderAll();
  });
}

function renderSettingsPanel(): void {
  if (isEditorOpen) {
    renderEditorSidePanel();
    return;
  }

  const isMultiSupported = engineMode === 'multi-thread';
  const moves = game.history();
  const moveRows: string[] = [];
  for (let i = 0; i < moves.length; i += 2) {
    const num = Math.floor(i / 2) + 1;
    const wMove = moves[i] ?? '';
    const bMove = moves[i + 1] ?? '';
    moveRows.push(`
      <div class="grid grid-cols-7 text-xs py-1 px-2 rounded ${num % 2 === 0 ? 'bg-black/10' : ''}">
        <span class="col-span-1 opacity-55 font-mono">${num}.</span>
        <span class="col-span-3 font-semibold font-mono">${wMove}</span>
        <span class="col-span-3 font-semibold font-mono">${bMove}</span>
      </div>
    `);
  }

  const presetOptionsHtml = (
    [
      ['beginner', 'Tập sự (~1320)'],
      ['casual', 'Nghiệp dư (~1600)'],
      ['club', 'Câu lạc bộ (~1950)'],
      ['master', 'Kiện tướng (~2350)'],
      ['gm', 'Đại kiện tướng (~2800)'],
      ['max', '🔥 MAX STRENGTH (Full NNUE 3600+)'],
      ['custom', '⚙️ Tùy chỉnh thủ công'],
    ] as [StrengthPresetId, string][]
  )
    .map(
      ([id, label]) =>
        `<option value="${id}" class="bg-[#262421] text-white" ${botConfig.preset === id ? 'selected' : ''}>${label}</option>`
    )
    .join('');

  sidePanelEl.innerHTML = `
    <!-- Mode & Side Selection -->
    <div class="panel-card rounded-lg p-3 flex flex-col gap-3">
      <div class="grid grid-cols-2 gap-1.5 p-1 rounded-md sub-card">
        <button
          id="mode-bot"
          type="button"
          class="py-1.5 px-2 rounded text-xs font-bold cursor-pointer transition ${
            gameMode === 'bot' ? 'bg-[#81b64c] text-white shadow' : 'opacity-75 hover:opacity-100'
          }"
        >
          🤖 Đấu với Stockfish
        </button>
        <button
          id="mode-pvp"
          type="button"
          class="py-1.5 px-2 rounded text-xs font-bold cursor-pointer transition ${
            gameMode === 'pvp' ? 'bg-[#81b64c] text-white shadow' : 'opacity-75 hover:opacity-100'
          }"
        >
          👥 2 Người Chơi (Offline)
        </button>
      </div>

      ${
        gameMode === 'bot'
          ? `
        <!-- Player Color Picker -->
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold opacity-85">Chọn quân khi ván mới:</span>
          <div class="flex gap-1">
            ${(
              [
                ['w', '♔ Trắng'],
                ['random', '🎲 Ngẫu nhiên'],
                ['b', '♚ Đen'],
              ] as [PlayerSidePref, string][]
            )
              .map(
                ([val, txt]) => `
              <button
                type="button"
                data-side-pref="${val}"
                class="px-2.5 py-1 rounded text-xs font-semibold cursor-pointer border ${
                  playerSidePref === val
                    ? 'border-[#81b64c] bg-[#81b64c]/20 font-bold'
                    : 'sub-card opacity-80'
                }"
              >
                ${txt}
              </button>
            `
              )
              .join('')}
          </div>
        </div>

        <!-- Stockfish Strength Config -->
        <div class="sub-card rounded-lg p-2.5 flex flex-col gap-2.5">
          <div class="flex items-center justify-between">
            <label for="sel-preset" class="text-xs font-bold uppercase tracking-wide opacity-85">
              Cấp độ Stockfish 19 NNUE
            </label>
            ${
              botConfig.preset === 'max'
                ? '<span class="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 border border-red-500/40">MAX NNUE</span>'
                : ''
            }
          </div>

          <select
            id="sel-preset"
            class="w-full rounded px-2.5 py-2 text-xs font-semibold panel-card focus:outline-none focus:ring-1 focus:ring-[#81b64c]"
          >
            ${presetOptionsHtml}
          </select>

          ${
            botConfig.preset !== 'max'
              ? `
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <div>
                <div class="flex justify-between text-[11px] mb-1">
                  <span class="opacity-80">Skill Level</span>
                  <b id="lbl-skill">${botConfig.skillLevel} / 20</b>
                </div>
                <input id="rng-skill" type="range" min="0" max="20" step="1" value="${botConfig.skillLevel}" class="w-full" />
              </div>

              <div>
                <div class="flex justify-between text-[11px] mb-1">
                  <label class="flex items-center gap-1 cursor-pointer">
                    <input id="chk-limit-elo" type="checkbox" ${botConfig.limitStrength ? 'checked' : ''} class="accent-[#81b64c]" />
                    <span class="opacity-80">Giới hạn Elo</span>
                  </label>
                  <b id="lbl-elo">${botConfig.limitStrength ? botConfig.elo : 'Tắt'}</b>
                </div>
                <input id="rng-elo" type="range" min="1320" max="3190" step="10" value="${botConfig.elo}" ${botConfig.limitStrength ? '' : 'disabled'} class="w-full disabled:opacity-35" />
              </div>
            </div>
          `
              : `
            <div class="text-[11px] text-[#9ad05c] leading-snug">
              Chế độ <b>MAX STRENGTH</b> tắt mọi giới hạn Elo/Skill (Skill 20, Full NNUE ~50MB+ network). Tinh chỉnh tài nguyên tính toán bên dưới:
            </div>
          `
          }

          <!-- Engine Search & Hardware Parameters (always adjustable, spotlighted in MAX STRENGTH) -->
          <div class="grid grid-cols-2 gap-2.5 pt-1 border-t border-white/10">
            <div>
              <div class="flex justify-between text-[11px] mb-1">
                <span class="opacity-80">TG suy nghĩ/nước</span>
                <b id="lbl-movetime">${botConfig.moveTimeMs === 0 ? 'KGH' : `${(botConfig.moveTimeMs / 1000).toFixed(1)}s`}</b>
              </div>
              <input id="rng-movetime" type="range" min="0" max="15000" step="250" value="${botConfig.moveTimeMs}" class="w-full" />
            </div>

            <div>
              <div class="flex justify-between text-[11px] mb-1">
                <span class="opacity-80">Depth tối đa</span>
                <b id="lbl-depth">${botConfig.maxDepth === 0 ? 'KGH' : botConfig.maxDepth}</b>
              </div>
              <input id="rng-depth" type="range" min="0" max="32" step="1" value="${botConfig.maxDepth}" class="w-full" />
            </div>

            <div>
              <div class="flex justify-between text-[11px] mb-1">
                <span class="opacity-80">Hash Table</span>
                <b>${botConfig.hashMb} MB</b>
              </div>
              <select id="sel-hash" class="w-full rounded px-2 py-1 text-xs panel-card">
                ${[16, 32, 64, 128, 256]
                  .map(
                    (mb) =>
                      `<option value="${mb}" class="bg-[#262421] text-white" ${botConfig.hashMb === mb ? 'selected' : ''}>${mb} MB</option>`
                  )
                  .join('')}
              </select>
            </div>

            <div>
              <div class="flex justify-between text-[11px] mb-1">
                <span class="opacity-80">Threads (Luồng)</span>
                <b>${isMultiSupported ? `${botConfig.threads} / ${hwThreads}` : '1 (Fallback)'}</b>
              </div>
              <input
                id="rng-threads"
                type="range"
                min="1"
                max="${hwThreads}"
                step="1"
                value="${isMultiSupported ? botConfig.threads : 1}"
                ${isMultiSupported ? '' : 'disabled'}
                title="${
                  isMultiSupported
                    ? 'Số luồng CPU cho Stockfish WASM'
                    : 'WebView hiện tại không bật SharedArrayBuffer nên tự động chạy Single-thread Full NNUE ổn định'
                }"
                class="w-full disabled:opacity-40"
              />
            </div>
          </div>

          <button id="btn-apply-newgame" type="button" class="btn-chess-green w-full py-2 rounded text-xs cursor-pointer mt-0.5">
            Bắt đầu ván mới với cấu hình này
          </button>
        </div>
      `
          : `
        <!-- 2 Players Offline Settings -->
        <div class="sub-card rounded-lg p-2.5 flex flex-col gap-2">
          <div class="text-xs font-bold">Chế độ 2 Người Chơi trên cùng thiết bị</div>
          <label class="flex items-center justify-between text-xs cursor-pointer py-1">
            <span class="opacity-85">Tự động xoay bàn cờ sau mỗi nước đi</span>
            <input id="chk-autoflip-pvp" type="checkbox" ${autoFlipPvp ? 'checked' : ''} class="w-4 h-4 accent-[#81b64c]" />
          </label>
          <div class="text-[11px] opacity-70">
            Mẹo: Bạn có thể bấm nút <b>Eval: Bật/Tắt</b> ở góc trên để ẩn thanh đánh giá Stockfish khi đấu đối kháng công bằng.
          </div>
          <button id="btn-new-pvp" type="button" class="btn-chess-green w-full py-2 rounded text-xs cursor-pointer">
            Ván mới 2 Người Chơi
          </button>
        </div>
      `
      }
    </div>

    <!-- Move History Panel -->
    <div class="panel-card rounded-lg p-3 flex flex-col gap-2">
      <div class="flex items-center justify-between">
        <span class="text-xs font-bold uppercase tracking-wide opacity-80">Biên bản nước đi (${moves.length})</span>
        <button id="btn-copy-fen" type="button" class="text-[11px] px-2 py-0.5 rounded sub-card cursor-pointer hover:opacity-90">
          Copy FEN
        </button>
      </div>
      <div id="move-list-scroll" class="sub-card rounded p-1.5 max-h-48 overflow-y-auto flex flex-col gap-0.5">
        ${
          moveRows.length > 0
            ? moveRows.join('')
            : '<div class="text-xs opacity-50 text-center py-4">Chưa có nước đi nào</div>'
        }
      </div>
    </div>
  `;

  const moveScroll = document.getElementById('move-list-scroll');
  if (moveScroll) moveScroll.scrollTop = moveScroll.scrollHeight;

  // Bind Mode switches
  document.getElementById('mode-bot')?.addEventListener('click', () => {
    if (gameMode !== 'bot') {
      gameMode = 'bot';
      humanColor = playerSidePref === 'b' ? 'b' : 'w';
      boardOrientation = humanColor;
      renderAll();
      scheduleEngineWork();
    }
  });

  document.getElementById('mode-pvp')?.addEventListener('click', () => {
    if (gameMode !== 'pvp') {
      gameMode = 'pvp';
      isBotThinking = false;
      engine.cancelCurrentSearch();
      renderAll();
      scheduleEngineWork();
    }
  });

  // Bind Player color preference
  sidePanelEl.querySelectorAll<HTMLButtonElement>('[data-side-pref]').forEach((btn) => {
    btn.addEventListener('click', () => {
      playerSidePref = btn.dataset.sidePref as PlayerSidePref;
      startNewGame(DEFAULT_POSITION, 'bot');
    });
  });

  // Bind Stockfish Strength controls
  document.getElementById('sel-preset')?.addEventListener('change', (ev) => {
    const val = (ev.target as HTMLSelectElement).value as StrengthPresetId;
    if (val === 'custom') {
      botConfig.preset = 'custom';
    } else {
      const p = STRENGTH_PRESETS[val];
      botConfig = {
        ...botConfig,
        preset: p.preset,
        skillLevel: p.skillLevel,
        limitStrength: p.limitStrength,
        elo: p.elo,
        moveTimeMs: p.moveTimeMs,
        maxDepth: p.maxDepth,
      };
    }
    renderPlayerBars();
    renderSettingsPanel();
  });

  document.getElementById('rng-skill')?.addEventListener('input', (ev) => {
    botConfig.preset = 'custom';
    botConfig.skillLevel = Number((ev.target as HTMLInputElement).value);
    const lbl = document.getElementById('lbl-skill');
    if (lbl) lbl.textContent = `${botConfig.skillLevel} / 20`;
    renderPlayerBars();
  });

  document.getElementById('chk-limit-elo')?.addEventListener('change', (ev) => {
    botConfig.preset = 'custom';
    botConfig.limitStrength = (ev.target as HTMLInputElement).checked;
    renderPlayerBars();
    renderSettingsPanel();
  });

  document.getElementById('rng-elo')?.addEventListener('input', (ev) => {
    botConfig.preset = 'custom';
    botConfig.elo = Number((ev.target as HTMLInputElement).value);
    const lbl = document.getElementById('lbl-elo');
    if (lbl) lbl.textContent = String(botConfig.elo);
    renderPlayerBars();
  });

  document.getElementById('rng-movetime')?.addEventListener('input', (ev) => {
    let ms = Number((ev.target as HTMLInputElement).value);
    // Guarantee at least one search stopping condition (time or depth)
    if (ms === 0 && botConfig.maxDepth === 0) {
      ms = 500;
      (ev.target as HTMLInputElement).value = '500';
    }
    botConfig.moveTimeMs = ms;
    const lbl = document.getElementById('lbl-movetime');
    if (lbl) lbl.textContent = ms === 0 ? 'KGH' : `${(ms / 1000).toFixed(1)}s`;
  });

  document.getElementById('rng-depth')?.addEventListener('input', (ev) => {
    let d = Number((ev.target as HTMLInputElement).value);
    if (d === 0 && botConfig.moveTimeMs === 0) {
      botConfig.moveTimeMs = 2000;
    }
    botConfig.maxDepth = d;
    const lbl = document.getElementById('lbl-depth');
    if (lbl) lbl.textContent = d === 0 ? 'KGH' : String(d);
    const mtLbl = document.getElementById('lbl-movetime');
    if (mtLbl) {
      mtLbl.textContent =
        botConfig.moveTimeMs === 0 ? 'KGH' : `${(botConfig.moveTimeMs / 1000).toFixed(1)}s`;
    }
  });

  document.getElementById('sel-hash')?.addEventListener('change', (ev) => {
    botConfig.hashMb = Number((ev.target as HTMLSelectElement).value);
  });

  document.getElementById('rng-threads')?.addEventListener('change', (ev) => {
    botConfig.threads = Number((ev.target as HTMLInputElement).value);
    renderSettingsPanel();
  });

  document.getElementById('btn-apply-newgame')?.addEventListener('click', () => {
    startNewGame(DEFAULT_POSITION, 'bot');
  });

  document.getElementById('chk-autoflip-pvp')?.addEventListener('change', (ev) => {
    autoFlipPvp = (ev.target as HTMLInputElement).checked;
    if (autoFlipPvp) {
      boardOrientation = game.turn();
      renderAll();
    }
  });

  document.getElementById('btn-new-pvp')?.addEventListener('click', () => {
    startNewGame(DEFAULT_POSITION, 'pvp');
  });

  document.getElementById('btn-copy-fen')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    try {
      await navigator.clipboard.writeText(game.fen());
      btn.textContent = '✓ Đã copy!';
      setTimeout(() => {
        btn.textContent = 'Copy FEN';
      }, 1400);
    } catch {
      window.prompt('Copy FEN:', game.fen());
    }
  });
}

function renderEditorSidePanel(): void {
  editorState.castling = sanitizeCastling(editorState.board, editorState.castling);
  const validation = validateEditorState(editorState);

  const isToolSelected = (tool: EditorTool): boolean => {
    if (typeof tool === 'string' || typeof editorTool === 'string') {
      return tool === editorTool;
    }
    return tool.color === editorTool.color && tool.type === editorTool.type;
  };

  const whitePieces = EDITOR_PALETTE.filter((p) => p.color === 'w');
  const blackPieces = EDITOR_PALETTE.filter((p) => p.color === 'b');

  const canWK =
    editorState.board.e1?.color === 'w' &&
    editorState.board.e1?.type === 'k' &&
    editorState.board.h1?.color === 'w' &&
    editorState.board.h1?.type === 'r';
  const canWQ =
    editorState.board.e1?.color === 'w' &&
    editorState.board.e1?.type === 'k' &&
    editorState.board.a1?.color === 'w' &&
    editorState.board.a1?.type === 'r';
  const canBK =
    editorState.board.e8?.color === 'b' &&
    editorState.board.e8?.type === 'k' &&
    editorState.board.h8?.color === 'b' &&
    editorState.board.h8?.type === 'r';
  const canBQ =
    editorState.board.e8?.color === 'b' &&
    editorState.board.e8?.type === 'k' &&
    editorState.board.a8?.color === 'b' &&
    editorState.board.a8?.type === 'r';

  sidePanelEl.innerHTML = `
    <div class="panel-card rounded-lg p-3 flex flex-col gap-3 border-amber-400/50">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-sm font-bold text-amber-400">🛠️ Sắp xếp bàn cờ (Board Editor)</h2>
          <p class="text-[11px] opacity-75">Chọn quân bên dưới rồi chạm lên ô cờ, hoặc kéo quân trực tiếp trên bàn cờ.</p>
        </div>
      </div>

      <!-- Tool Mode: Move & Eraser -->
      <div class="grid grid-cols-2 gap-1.5">
        <button
          id="ed-tool-move"
          type="button"
          class="py-1.5 px-2 rounded text-xs font-semibold cursor-pointer border ${
            isToolSelected('move')
              ? 'border-amber-400 bg-amber-400/20 text-amber-300 font-bold'
              : 'sub-card'
          }"
        >
          ✋ Kéo / Di chuyển quân
        </button>
        <button
          id="ed-tool-trash"
          type="button"
          class="py-1.5 px-2 rounded text-xs font-semibold cursor-pointer border ${
            isToolSelected('trash')
              ? 'border-red-400 bg-red-500/20 text-red-300 font-bold'
              : 'sub-card'
          }"
        >
          🗑️ Xóa quân trên ô
        </button>
      </div>

      <!-- Piece Palette -->
      <div class="sub-card rounded-lg p-2 flex flex-col gap-2">
        <div class="grid grid-cols-6 gap-1.5">
          ${whitePieces
            .map(
              (p) => `
            <button
              type="button"
              data-ed-piece="${p.color}${p.type}"
              title="${p.label}"
              class="aspect-square rounded bg-[#eeeed2] flex items-center justify-center cursor-pointer transition ${
                isToolSelected({ color: p.color, type: p.type })
                  ? 'ring-3 ring-amber-400 scale-105'
                  : 'opacity-85 hover:opacity-100'
              }"
            >
              <img src="${pieceAssetUrl(p.color, p.type)}" alt="${p.label}" class="w-9 h-9" />
            </button>
          `
            )
            .join('')}
        </div>
        <div class="grid grid-cols-6 gap-1.5">
          ${blackPieces
            .map(
              (p) => `
            <button
              type="button"
              data-ed-piece="${p.color}${p.type}"
              title="${p.label}"
              class="aspect-square rounded bg-[#769656] flex items-center justify-center cursor-pointer transition ${
                isToolSelected({ color: p.color, type: p.type })
                  ? 'ring-3 ring-amber-400 scale-105'
                  : 'opacity-85 hover:opacity-100'
              }"
            >
              <img src="${pieceAssetUrl(p.color, p.type)}" alt="${p.label}" class="w-9 h-9" />
            </button>
          `
            )
            .join('')}
        </div>
      </div>

      <!-- Side to Move -->
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-semibold">Bên đi trước:</span>
        <div class="grid grid-cols-2 gap-1.5 flex-1 max-w-[240px]">
          <button
            id="ed-turn-w"
            type="button"
            class="py-1.5 rounded text-xs font-bold cursor-pointer border ${
              editorState.turn === 'w'
                ? 'border-[#81b64c] bg-[#81b64c]/25'
                : 'sub-card opacity-75'
            }"
          >
            ♔ Trắng đi
          </button>
          <button
            id="ed-turn-b"
            type="button"
            class="py-1.5 rounded text-xs font-bold cursor-pointer border ${
              editorState.turn === 'b'
                ? 'border-[#81b64c] bg-[#81b64c]/25'
                : 'sub-card opacity-75'
            }"
          >
            ♚ Đen đi
          </button>
        </div>
      </div>

      <!-- Castling Rights -->
      <div class="sub-card rounded p-2 flex flex-col gap-1.5">
        <span class="text-[11px] font-semibold opacity-80">Quyền nhập thành:</span>
        <div class="grid grid-cols-2 gap-1.5 text-xs">
          <label class="flex items-center gap-1.5 ${canWK ? 'cursor-pointer' : 'opacity-40'}">
            <input id="ed-c-wk" type="checkbox" ${editorState.castling.wK ? 'checked' : ''} ${canWK ? '' : 'disabled'} class="accent-[#81b64c]" />
            <span>Trắng O-O</span>
          </label>
          <label class="flex items-center gap-1.5 ${canWQ ? 'cursor-pointer' : 'opacity-40'}">
            <input id="ed-c-wq" type="checkbox" ${editorState.castling.wQ ? 'checked' : ''} ${canWQ ? '' : 'disabled'} class="accent-[#81b64c]" />
            <span>Trắng O-O-O</span>
          </label>
          <label class="flex items-center gap-1.5 ${canBK ? 'cursor-pointer' : 'opacity-40'}">
            <input id="ed-c-bk" type="checkbox" ${editorState.castling.bK ? 'checked' : ''} ${canBK ? '' : 'disabled'} class="accent-[#81b64c]" />
            <span>Đen O-O</span>
          </label>
          <label class="flex items-center gap-1.5 ${canBQ ? 'cursor-pointer' : 'opacity-40'}">
            <input id="ed-c-bq" type="checkbox" ${editorState.castling.bQ ? 'checked' : ''} ${canBQ ? '' : 'disabled'} class="accent-[#81b64c]" />
            <span>Đen O-O-O</span>
          </label>
        </div>
      </div>

      <!-- Board Presets -->
      <div class="grid grid-cols-2 gap-1.5">
        <button id="ed-reset-start" type="button" class="sub-card py-1.5 rounded text-xs font-semibold cursor-pointer hover:opacity-90">
          ♟️ Bàn cờ chuẩn
        </button>
        <button id="ed-clear-kings" type="button" class="sub-card py-1.5 rounded text-xs font-semibold cursor-pointer hover:opacity-90">
          🧹 Xóa bàn (Giữ 2 Vua)
        </button>
      </div>

      <!-- FEN Input / Output -->
      <div class="flex flex-col gap-1">
        <span class="text-[11px] font-semibold opacity-80">Mã FEN:</span>
        <div class="flex gap-1.5">
          <input
            id="ed-fen-input"
            type="text"
            value="${validation.fen}"
            class="flex-1 min-w-0 rounded px-2 py-1.5 text-[11px] font-mono sub-card focus:outline-none focus:ring-1 focus:ring-[#81b64c]"
          />
          <button id="ed-load-fen" type="button" class="px-2.5 py-1.5 rounded text-xs font-semibold sub-card cursor-pointer shrink-0">
            Nạp FEN
          </button>
        </div>
        ${editorFenInputMsg ? `<span class="text-[11px] text-amber-400">${editorFenInputMsg}</span>` : ''}
      </div>

      <!-- Validation & Launch Actions -->
      <div class="text-xs px-2.5 py-2 rounded ${
        validation.ok
          ? 'bg-[#81b64c]/15 text-[#9ad05c] border border-[#81b64c]/35'
          : 'bg-red-500/15 text-red-300 border border-red-500/35'
      }">
        ${validation.ok ? '✓ Thế cờ hợp lệ!' : `⚠ ${validation.error}`}
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          id="ed-play-bot-as-turn"
          type="button"
          ${validation.ok ? '' : 'disabled'}
          class="btn-chess-green py-2 px-3 rounded text-xs cursor-pointer"
        >
          🤖 Đấu với Bot (Bạn cầm ${editorState.turn === 'w' ? 'Trắng' : 'Đen'})
        </button>
        <button
          id="ed-play-bot-let-sf"
          type="button"
          ${validation.ok ? '' : 'disabled'}
          class="py-2 px-3 rounded text-xs font-bold sub-card border border-[#81b64c]/50 cursor-pointer disabled:opacity-40"
        >
          🤖 Để Bot đi trước (${editorState.turn === 'w' ? 'Trắng' : 'Đen'})
        </button>
        <button
          id="ed-play-pvp"
          type="button"
          ${validation.ok ? '' : 'disabled'}
          class="py-2 px-3 rounded text-xs font-bold sub-card cursor-pointer disabled:opacity-40"
        >
          👥 Chơi 2 Người từ thế cờ này
        </button>
        <button
          id="ed-cancel"
          type="button"
          class="py-2 px-3 rounded text-xs font-semibold sub-card cursor-pointer opacity-80 hover:opacity-100"
        >
          Quay lại ván cũ
        </button>
      </div>
    </div>
  `;

  document.getElementById('ed-tool-move')?.addEventListener('click', () => {
    editorTool = 'move';
    renderEditorSidePanel();
  });
  document.getElementById('ed-tool-trash')?.addEventListener('click', () => {
    editorTool = 'trash';
    renderEditorSidePanel();
  });

  sidePanelEl.querySelectorAll<HTMLButtonElement>('[data-ed-piece]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.edPiece!;
      const nextColor = code[0] as Color;
      const nextType = code[1] as PieceSymbol;
      if (
        typeof editorTool !== 'string' &&
        editorTool.color === nextColor &&
        editorTool.type === nextType
      ) {
        editorTool = 'move';
      } else {
        editorTool = { color: nextColor, type: nextType };
      }
      renderEditorSidePanel();
    });
  });

  document.getElementById('ed-turn-w')?.addEventListener('click', () => {
    editorState.turn = 'w';
    renderPlayerBars();
    renderEditorSidePanel();
  });
  document.getElementById('ed-turn-b')?.addEventListener('click', () => {
    editorState.turn = 'b';
    renderPlayerBars();
    renderEditorSidePanel();
  });

  const bindCastle = (id: string, key: keyof EditorState['castling']) => {
    document.getElementById(id)?.addEventListener('change', (ev) => {
      editorState.castling[key] = (ev.target as HTMLInputElement).checked;
      renderEditorSidePanel();
    });
  };
  bindCastle('ed-c-wk', 'wK');
  bindCastle('ed-c-wq', 'wQ');
  bindCastle('ed-c-bk', 'bK');
  bindCastle('ed-c-bq', 'bQ');

  document.getElementById('ed-reset-start')?.addEventListener('click', () => {
    editorState = fenToEditorState(DEFAULT_POSITION);
    editorFenInputMsg = '';
    renderAll();
  });

  document.getElementById('ed-clear-kings')?.addEventListener('click', () => {
    editorState = kingsOnlyEditorState(editorState.turn);
    editorFenInputMsg = '';
    renderAll();
  });

  document.getElementById('ed-load-fen')?.addEventListener('click', () => {
    const input = document.getElementById('ed-fen-input') as HTMLInputElement | null;
    const raw = input?.value.trim() ?? '';
    if (!raw) return;
    try {
      const probe = new Chess(raw);
      editorState = fenToEditorState(probe.fen());
      editorFenInputMsg = '✓ Đã nạp FEN thành công';
      renderAll();
    } catch {
      editorFenInputMsg = '⚠ Mã FEN nhập vào không hợp lệ';
      renderEditorSidePanel();
    }
  });

  document.getElementById('ed-play-bot-as-turn')?.addEventListener('click', () => {
    if (!validation.ok) return;
    playerSidePref = editorState.turn;
    startNewGame(validation.fen, 'bot');
  });

  document.getElementById('ed-play-bot-let-sf')?.addEventListener('click', () => {
    if (!validation.ok) return;
    playerSidePref = editorState.turn === 'w' ? 'b' : 'w';
    startNewGame(validation.fen, 'bot');
  });

  document.getElementById('ed-play-pvp')?.addEventListener('click', () => {
    if (!validation.ok) return;
    startNewGame(validation.fen, 'pvp');
  });

  document.getElementById('ed-cancel')?.addEventListener('click', closeBoardEditor);
}

function renderAll(): void {
  renderTheme();
  renderStatusHeader();
  renderPlayerBars();
  renderEvalBar();
  renderBoardArea();
  renderQuickToolbar();
  renderSettingsPanel();
}

// --- Unified Pointer Events: Drag-and-Drop + Tap-Select-Tap (Touch & Mouse) ---
function createDragGhost(piece: Piece, size: number, x: number, y: number, isTouch: boolean): HTMLImageElement {
  const img = document.createElement('img');
  img.src = pieceAssetUrl(piece.color, piece.type);
  img.className = 'drag-ghost';
  const ghostSize = isTouch ? size * 1.18 : size * 1.04;
  img.style.width = `${ghostSize}px`;
  img.style.height = `${ghostSize}px`;
  positionDragGhost(img, ghostSize, x, y, isTouch);
  document.body.appendChild(img);
  return img;
}

function positionDragGhost(
  img: HTMLImageElement,
  ghostSize: number,
  x: number,
  y: number,
  isTouch: boolean
): void {
  const offsetY = isTouch ? -ghostSize * 0.72 : -ghostSize * 0.5;
  img.style.transform = `translate3d(${x - ghostSize * 0.5}px, ${y + offsetY}px, 0)`;
}

function cleanupActiveDrag(): void {
  if (activeDrag?.ghostEl) {
    activeDrag.ghostEl.remove();
  }
  activeDrag = null;
}

boardEl.addEventListener('pointerdown', (e: PointerEvent) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  if (pendingPromotion) return;

  const sq = squareFromClientPoint(boardEl, e.clientX, e.clientY);
  if (!sq) return;

  e.preventDefault();

  // --- Board Editor Pointer Interactions ---
  if (isEditorOpen) {
    if (editorTool === 'trash') {
      delete editorState.board[sq];
      renderPlayerBars();
      renderBoardArea();
      renderEditorSidePanel();
      return;
    }

    const existing = editorState.board[sq];
    if (editorTool === 'move') {
      if (!existing) return;
      try {
        boardEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore capture issues
      }
      activeDrag = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        sourceSquare: sq,
        piece: existing,
        startX: e.clientX,
        startY: e.clientY,
        hasMoved: false,
        wasAlreadySelected: false,
        hoverSquare: sq,
        ghostEl: null,
        squareSize: boardEl.getBoundingClientRect().width / 8,
      };
      return;
    }

    // Palette piece selected: if tapping an empty square or different piece, place it;
    // if dragging an existing piece, allow moving or toggling!
    if (existing && existing.color === editorTool.color && existing.type === editorTool.type) {
      delete editorState.board[sq];
    } else {
      editorState.board[sq] = { color: editorTool.color, type: editorTool.type };
    }
    renderPlayerBars();
    renderBoardArea();
    renderEditorSidePanel();
    return;
  }

  // --- Live Chess Play Pointer Interactions ---
  // 1) Tap-to-move onto a legal destination of the currently selected square
  if (selectedSquare && legalMovesFromSelected.some((m) => m.to === sq)) {
    tryPlayMove(selectedSquare, sq);
    return;
  }

  // 2) Tapping/Dragging own movable piece
  if (canHumanMovePieceAt(sq)) {
    const piece = game.get(sq)!;
    const wasAlreadySelected = selectedSquare === sq;
    selectSquare(sq);
    renderBoardArea();

    try {
      boardEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore capture issues
    }

    activeDrag = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      sourceSquare: sq,
      piece,
      startX: e.clientX,
      startY: e.clientY,
      hasMoved: false,
      wasAlreadySelected,
      hoverSquare: sq,
      ghostEl: null,
      squareSize: boardEl.getBoundingClientRect().width / 8,
    };
    return;
  }

  // 3) Tapping elsewhere clears selection
  if (selectedSquare) {
    selectSquare(null);
    renderBoardArea();
  }
});

boardEl.addEventListener('pointermove', (e: PointerEvent) => {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;

  const dx = e.clientX - activeDrag.startX;
  const dy = e.clientY - activeDrag.startY;
  const isTouch = activeDrag.pointerType === 'touch';

  if (!activeDrag.hasMoved && Math.hypot(dx, dy) > 6) {
    activeDrag.hasMoved = true;
    activeDrag.ghostEl = createDragGhost(
      activeDrag.piece,
      activeDrag.squareSize,
      e.clientX,
      e.clientY,
      isTouch
    );
    renderBoardArea();
  }

  if (activeDrag.hasMoved && activeDrag.ghostEl) {
    const ghostSize = isTouch ? activeDrag.squareSize * 1.18 : activeDrag.squareSize * 1.04;
    positionDragGhost(activeDrag.ghostEl, ghostSize, e.clientX, e.clientY, isTouch);

    const nextHover = squareFromClientPoint(boardEl, e.clientX, e.clientY);
    if (nextHover !== activeDrag.hoverSquare) {
      boardEl
        .querySelector(`[data-sq="${activeDrag.hoverSquare}"]`)
        ?.classList.remove('drag-hover');
      activeDrag.hoverSquare = nextHover;
      if (nextHover) {
        boardEl.querySelector(`[data-sq="${nextHover}"]`)?.classList.add('drag-hover');
      }
    }
  }
});

function finishPointerSession(e: PointerEvent, cancelled: boolean): void {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  const session = activeDrag;
  cleanupActiveDrag();

  try {
    if (boardEl.hasPointerCapture(e.pointerId)) {
      boardEl.releasePointerCapture(e.pointerId);
    }
  } catch {
    // ignore
  }

  if (cancelled) {
    renderBoardArea();
    return;
  }

  const targetSq = squareFromClientPoint(boardEl, e.clientX, e.clientY);

  if (isEditorOpen) {
    if (session.hasMoved) {
      delete editorState.board[session.sourceSquare];
      if (targetSq) {
        editorState.board[targetSq] = session.piece;
      }
      renderPlayerBars();
      renderBoardArea();
      renderEditorSidePanel();
    }
    return;
  }

  if (session.hasMoved) {
    if (targetSq && targetSq !== session.sourceSquare) {
      const moved = tryPlayMove(session.sourceSquare, targetSq);
      if (!moved) renderBoardArea();
    } else {
      renderBoardArea();
    }
  } else {
    // Pure tap: toggle off if it was already selected before pointerdown
    if (session.wasAlreadySelected && targetSq === session.sourceSquare) {
      selectSquare(null);
      renderBoardArea();
    }
  }
}

boardEl.addEventListener('pointerup', (e) => finishPointerSession(e, false));
boardEl.addEventListener('pointercancel', (e) => finishPointerSession(e, true));

// --- Boot ---
renderAll();
engine.init();
