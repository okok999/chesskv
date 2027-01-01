import type { Color } from 'chess.js';
import { parseUciInfoLine, type EvalScore } from './uciParser';

export type EngineRuntimeMode = 'loading' | 'multi-thread' | 'single-thread' | 'error';

export type StrengthPresetId =
  | 'beginner'
  | 'casual'
  | 'club'
  | 'master'
  | 'gm'
  | 'custom'
  | 'max';

export interface BotStrengthConfig {
  preset: StrengthPresetId;
  skillLevel: number; // 0..20
  limitStrength: boolean;
  elo: number; // 1320..3190
  moveTimeMs: number; // 200..30000 (0 = unlimited time, use depth)
  maxDepth: number; // 0 = no depth limit, 1..35
  hashMb: number; // 16..256
  threads: number; // 1..maxThreads
}

export const STRENGTH_PRESETS: Record<
  Exclude<StrengthPresetId, 'custom'>,
  Omit<BotStrengthConfig, 'hashMb' | 'threads'> & { label: string; subtitle: string }
> = {
  beginner: {
    preset: 'beginner',
    label: 'Tập sự (~1320)',
    subtitle: 'Skill 1 • Đi nhanh, dễ làm quen',
    skillLevel: 1,
    limitStrength: true,
    elo: 1320,
    moveTimeMs: 350,
    maxDepth: 5,
  },
  casual: {
    preset: 'casual',
    label: 'Nghiệp dư (~1600)',
    subtitle: 'Skill 6 • Phù hợp luyện chiến thuật',
    skillLevel: 6,
    limitStrength: true,
    elo: 1600,
    moveTimeMs: 650,
    maxDepth: 9,
  },
  club: {
    preset: 'club',
    label: 'Câu lạc bộ (~1950)',
    subtitle: 'Skill 11 • Chắc chắn, ít sót quân',
    skillLevel: 11,
    limitStrength: true,
    elo: 1950,
    moveTimeMs: 1000,
    maxDepth: 13,
  },
  master: {
    preset: 'master',
    label: 'Kiện tướng (~2350)',
    subtitle: 'Skill 16 • Tính toán sâu',
    skillLevel: 16,
    limitStrength: true,
    elo: 2350,
    moveTimeMs: 1400,
    maxDepth: 16,
  },
  gm: {
    preset: 'gm',
    label: 'Đại kiện tướng (~2800)',
    subtitle: 'Skill 19 • Đẳng cấp GM quốc tế',
    skillLevel: 19,
    limitStrength: true,
    elo: 2800,
    moveTimeMs: 1800,
    maxDepth: 19,
  },
  max: {
    preset: 'max',
    label: 'MAX STRENGTH (Full NNUE 3600+)',
    subtitle: 'Stockfish 19 Full NNUE không giới hạn sức mạnh',
    skillLevel: 20,
    limitStrength: false,
    elo: 3190,
    moveTimeMs: 2500,
    maxDepth: 22,
  },
};

export interface SearchRequest {
  fen: string;
  sideToMove: Color;
  isBotMove: boolean;
  config: BotStrengthConfig;
  onBestMove?: (uciMove: string, fen: string) => void;
}

export interface StockfishCallbacks {
  onStatusChange: (mode: EngineRuntimeMode, detail: string) => void;
  onLoadProgress: (percent: number) => void;
  onEval: (score: EvalScore, forFen: string) => void;
}

export function canUseMultiThreadWasm(): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && globalThis.crossOriginIsolated === true;
}

export function getHardwareThreads(): number {
  const hc = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 2;
  return Math.max(1, Math.min(8, hc));
}

export class StockfishClient {
  private worker: Worker | null = null;
  private mode: EngineRuntimeMode = 'loading';
  private callbacks: StockfishCallbacks;

  private isEngineReady = false;
  private isSearching = false;
  private stopSent = false;
  private pendingNewGame = true;

  private activeSearch: (SearchRequest & { cancelled: boolean }) | null = null;
  private queuedSearch: SearchRequest | null = null;
  private readyContinuation: (() => void) | null = null;

  private appliedHash = -1;
  private appliedThreads = -1;
  private appliedSkill = -1;
  private appliedLimit: boolean | null = null;
  private appliedElo = -1;

  constructor(callbacks: StockfishCallbacks) {
    this.callbacks = callbacks;
  }

  getRuntimeMode(): EngineRuntimeMode {
    return this.mode;
  }

  init(): void {
    if (canUseMultiThreadWasm()) {
      this.bootWorker('multi-thread', true);
    } else {
      // Android WebView / Capacitor without COOP+COEP SharedArrayBuffer -> safe direct fallback
      this.bootWorker('single-thread', false);
    }
  }

  private resolveAssetUrl(relPath: string): string {
    return new URL(relPath, window.location.href).href;
  }

  private bootWorker(targetMode: 'multi-thread' | 'single-thread', allowFallback: boolean): void {
    this.cleanupWorker();
    this.mode = 'loading';
    this.isEngineReady = false;
    this.isSearching = false;
    this.stopSent = false;
    this.appliedHash = -1;
    this.appliedThreads = -1;
    this.appliedSkill = -1;
    this.appliedLimit = null;
    this.appliedElo = -1;

    const isMulti = targetMode === 'multi-thread';
    const workerFile = isMulti ? './stockfish/worker-multi.js' : './stockfish/worker-single.js';
    const wasmFile = isMulti ? './stockfish/stockfish-19.wasm' : './stockfish/stockfish-19-single.wasm';

    this.callbacks.onStatusChange(
      'loading',
      isMulti
        ? 'Đang nạp Stockfish 19 Full NNUE (Multi-thread)...'
        : 'Đang nạp Stockfish 19 Full NNUE (Single-thread ổn định)...'
    );

    let settled = false;
    let initTimer: ReturnType<typeof setTimeout> | null = null;

    const triggerFallbackOrError = (reason: string) => {
      if (settled) return;
      settled = true;
      if (initTimer) clearTimeout(initTimer);
      this.cleanupWorker();
      if (allowFallback) {
        console.warn(`[Stockfish] Multi-thread failed (${reason}), falling back to single-thread Full NNUE.`);
        this.bootWorker('single-thread', false);
      } else {
        this.mode = 'error';
        this.callbacks.onStatusChange('error', `Không thể khởi tạo Stockfish NNUE: ${reason}`);
      }
    };

    try {
      const wasmUrl = this.resolveAssetUrl(wasmFile);
      const workerUrl = `${this.resolveAssetUrl(workerFile)}#${encodeURIComponent(wasmUrl)}`;
      const worker = new Worker(workerUrl);
      this.worker = worker;

      // Built-in stockfish.js 19 WASM download/stream progress reporting
      if (typeof MessageChannel !== 'undefined') {
        const channel = new MessageChannel();
        channel.port1.onmessage = (ev) => {
          if (ev.data && typeof ev.data.percent === 'number') {
            this.callbacks.onLoadProgress(Math.min(100, Math.round(ev.data.percent * 100)));
          }
        };
        worker.postMessage({ progressPort: channel.port2 }, [channel.port2]);
      }

      // Allow generous time for 94.5MB Full NNUE WASM compile on mid-range mobile devices
      initTimer = setTimeout(() => {
        if (!this.isEngineReady) {
          triggerFallbackOrError('Timeout khởi tạo WASM');
        }
      }, 45_000);

      worker.onerror = (err) => {
        if (!this.isEngineReady) {
          triggerFallbackOrError(err.message || 'Worker error');
        } else {
          console.error('[Stockfish] Runtime worker error:', err);
        }
      };

      worker.onmessage = (ev) => {
        const line = typeof ev.data === 'string' ? ev.data.trim() : '';
        if (!line) return;

        if (line === 'uciok') {
          if (initTimer) clearTimeout(initTimer);
          settled = true;
          this.mode = targetMode;
          this.isEngineReady = true;
          this.callbacks.onLoadProgress(100);
          this.callbacks.onStatusChange(
            targetMode,
            targetMode === 'multi-thread'
              ? 'Stockfish 19 Full NNUE • Đa luồng (SharedArrayBuffer)'
              : 'Stockfish 19 Full NNUE • Đơn luồng (Tự động tối ưu WebView)'
          );
          this.flushQueue();
          return;
        }

        if (line === 'readyok') {
          const cont = this.readyContinuation;
          this.readyContinuation = null;
          if (cont) cont();
          return;
        }

        if (line.startsWith('info ') && this.activeSearch && !this.activeSearch.cancelled) {
          const parsed = parseUciInfoLine(line, this.activeSearch.sideToMove);
          if (parsed) {
            this.callbacks.onEval(parsed, this.activeSearch.fen);
          }
          return;
        }

        if (line.startsWith('bestmove ')) {
          const finished = this.activeSearch;
          this.activeSearch = null;
          this.isSearching = false;
          this.stopSent = false;

          const match = /^bestmove\s+([a-h][1-8][a-h][1-8][qrbn]?)/.exec(line);
          if (
            match &&
            finished &&
            !finished.cancelled &&
            finished.isBotMove &&
            finished.onBestMove
          ) {
            finished.onBestMove(match[1], finished.fen);
          }

          this.flushQueue();
        }
      };

      worker.postMessage('uci');
    } catch (e) {
      triggerFallbackOrError(e instanceof Error ? e.message : String(e));
    }
  }

  requestNewGame(): void {
    this.pendingNewGame = true;
    this.cancelCurrentSearch();
  }

  cancelCurrentSearch(): void {
    this.queuedSearch = null;
    if (this.activeSearch) {
      this.activeSearch.cancelled = true;
    }
    if (this.isSearching && !this.stopSent && this.worker) {
      this.stopSent = true;
      this.worker.postMessage('stop');
    }
  }

  requestSearch(req: SearchRequest): void {
    this.queuedSearch = req;
    if (!this.isEngineReady || !this.worker) return;

    if (this.isSearching) {
      if (this.activeSearch) {
        this.activeSearch.cancelled = true;
      }
      if (!this.stopSent) {
        this.stopSent = true;
        this.worker.postMessage('stop');
      }
      return;
    }

    this.flushQueue();
  }

  private flushQueue(): void {
    if (!this.isEngineReady || !this.worker || this.isSearching || this.readyContinuation) return;
    const next = this.queuedSearch;
    if (!next) return;
    this.queuedSearch = null;

    const worker = this.worker;
    const cfg = next.config;

    // Update Hash & Threads only when changed to preserve transposition table across moves
    const targetHash = Math.max(16, Math.min(256, cfg.hashMb));
    if (this.appliedHash !== targetHash) {
      worker.postMessage(`setoption name Hash value ${targetHash}`);
      this.appliedHash = targetHash;
    }

    if (this.mode === 'multi-thread') {
      const targetThreads = Math.max(1, Math.min(getHardwareThreads(), cfg.threads));
      if (this.appliedThreads !== targetThreads) {
        worker.postMessage(`setoption name Threads value ${targetThreads}`);
        this.appliedThreads = targetThreads;
      }
    }

    // Eval searches always use uncapped Full NNUE so Eval Bar reflects true position truth
    const isUncapped = !next.isBotMove || cfg.preset === 'max' || !cfg.limitStrength;
    const targetLimit = !isUncapped;
    const targetSkill = !next.isBotMove || cfg.preset === 'max' ? 20 : cfg.skillLevel;
    const targetElo = Math.max(1320, Math.min(3190, cfg.elo));

    if (this.appliedLimit !== targetLimit) {
      worker.postMessage(`setoption name UCI_LimitStrength value ${targetLimit ? 'true' : 'false'}`);
      this.appliedLimit = targetLimit;
    }
    if (targetLimit && this.appliedElo !== targetElo) {
      worker.postMessage(`setoption name UCI_Elo value ${targetElo}`);
      this.appliedElo = targetElo;
    }
    if (this.appliedSkill !== targetSkill) {
      worker.postMessage(`setoption name Skill Level value ${targetSkill}`);
      this.appliedSkill = targetSkill;
    }

    if (this.pendingNewGame) {
      this.pendingNewGame = false;
      worker.postMessage('ucinewgame');
    }

    this.readyContinuation = () => {
      if (!this.worker) return;
      // If a newer search arrived while waiting for readyok, run the newer one instead
      if (this.queuedSearch) {
        this.flushQueue();
        return;
      }
      this.activeSearch = { ...next, cancelled: false };
      this.isSearching = true;
      this.stopSent = false;

      this.worker.postMessage(`position fen ${next.fen}`);

      let goCmd: string;
      if (!next.isBotMove) {
        // shortcut: Eval Bar caps background search at depth 18 / 1.6s to save mobile battery, switch to go infinite if adding dedicated analysis mode
        goCmd = 'go depth 18 movetime 1600';
      } else {
        const parts = ['go'];
        if (cfg.maxDepth > 0) parts.push(`depth ${cfg.maxDepth}`);
        if (cfg.moveTimeMs > 0) parts.push(`movetime ${cfg.moveTimeMs}`);
        if (parts.length === 1) parts.push('movetime 2000');
        goCmd = parts.join(' ');
      }
      this.worker.postMessage(goCmd);
    };

    worker.postMessage('isready');
  }

  private cleanupWorker(): void {
    this.readyContinuation = null;
    this.activeSearch = null;
    if (this.worker) {
      try {
        this.worker.onmessage = null;
        this.worker.onerror = null;
        this.worker.terminate();
      } catch {
        // ignore termination errors
      }
      this.worker = null;
    }
  }

  destroy(): void {
    this.queuedSearch = null;
    this.cleanupWorker();
  }
}
