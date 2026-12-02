import { monitorEventLoopDelay } from 'perf_hooks';
import { Worker } from 'worker_threads';

export interface EventLoopMetrics {
  mean: number;
  p99: number;
  max: number;
  watchdogActive: boolean;
}

export interface WatchdogOptions {
  heartbeatIntervalMs?: number;
  checkIntervalMs?: number;
  warnLagMs?: number;
  fatalLagMs?: number;
  forceEnable?: boolean;
}

export interface WatchdogController {
  getMetrics: () => EventLoopMetrics;
  stop: () => Promise<void>;
}

const NS_PER_MS = 1_000_000;

function roundMs(ns: number): number {
  if (!Number.isFinite(ns) || ns < 0) return 0;
  return Math.round((ns / NS_PER_MS) * 100) / 100;
}

const WORKER_SCRIPT = `
const { workerData } = require('worker_threads');
const { sharedBuffer, parentPid, checkIntervalMs, warnLagMs, fatalLagMs } = workerData;
const view = new Int32Array(sharedBuffer);

let lastTick = Atomics.load(view, 0);
let lastProgressAt = Date.now();
let warned = false;

const timer = setInterval(() => {
  if (Atomics.load(view, 1) === 1) {
    clearInterval(timer);
    process.exit(0);
  }

  const currentTick = Atomics.load(view, 0);
  const now = Date.now();

  if (currentTick !== lastTick) {
    lastTick = currentTick;
    lastProgressAt = now;
    warned = false;
    return;
  }

  const stalledMs = now - lastProgressAt;
  if (stalledMs >= fatalLagMs) {
    process.stderr.write(
      '[Watchdog] CRITICO: Event loop bloqueado durante ' + stalledMs +
      'ms (>= ' + fatalLagMs + 'ms). Terminando PID ' + parentPid + ' para auto-recuperacion.\\n'
    );
    try {
      process.kill(parentPid, 'SIGKILL');
    } catch (err) {
      process.stderr.write('[Watchdog] Error ejecutando SIGKILL: ' + String(err) + '\\n');
    }
    clearInterval(timer);
    process.exit(1);
  } else if (stalledMs >= warnLagMs && !warned) {
    warned = true;
    process.stderr.write(
      '[Watchdog] ALERTA: Event loop principal sin responder durante ' + stalledMs + 'ms.\\n'
    );
  }
}, checkIntervalMs);
`;

/**
 * Starts event loop delay telemetry + an isolated OS-thread Worker watchdog.
 * Even if the main Node.js event loop is 100% frozen by synchronous JS, the Worker
 * keeps ticking on its own thread and triggers a clean container restart via SIGKILL
 * (picked up immediately by Docker restart: always) without requiring docker.sock.
 */
export function startEventLoopWatchdog(options: WatchdogOptions = {}): WatchdogController {
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 2_000;
  const checkIntervalMs = options.checkIntervalMs ?? 5_000;
  const warnLagMs = options.warnLagMs ?? 10_000;
  const envFatal = Number(process.env.WATCHDOG_FATAL_LAG_MS);
  const fatalLagMs = options.fatalLagMs ?? (Number.isFinite(envFatal) && envFatal >= 5_000 ? envFatal : 25_000);

  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();

  let snapshot: { mean: number; p99: number; max: number } = { mean: 0, p99: 0, max: 0 };

  const sampleTimer = setInterval(() => {
    snapshot = {
      mean: roundMs(histogram.mean),
      p99: roundMs(histogram.percentile(99)),
      max: roundMs(histogram.max),
    };
    if (snapshot.p99 > 250) {
      console.warn(
        `[EventLoop] Lag alto detectado: p99=${snapshot.p99}ms mean=${snapshot.mean}ms max=${snapshot.max}ms`
      );
    }
    histogram.reset();
  }, 30_000);
  sampleTimer.unref();

  const shouldEnableWorker =
    options.forceEnable === true ||
    (process.env.WATCHDOG_ENABLED !== 'false' && process.env.NODE_ENV !== 'test');

  let worker: Worker | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let sharedView: Int32Array | null = null;

  if (shouldEnableWorker) {
    try {
      const sharedBuffer = new SharedArrayBuffer(8);
      sharedView = new Int32Array(sharedBuffer);
      Atomics.store(sharedView, 0, 1);
      Atomics.store(sharedView, 1, 0);

      heartbeatTimer = setInterval(() => {
        if (sharedView) {
          Atomics.add(sharedView, 0, 1);
        }
      }, heartbeatIntervalMs);
      heartbeatTimer.unref();

      worker = new Worker(WORKER_SCRIPT, {
        eval: true,
        workerData: {
          sharedBuffer,
          parentPid: process.pid,
          checkIntervalMs,
          warnLagMs,
          fatalLagMs,
        },
      });
      worker.unref();
      worker.on('error', (err) => {
        console.error('[Watchdog] Error en worker thread:', err);
      });
    } catch (err) {
      console.warn('[Watchdog] No se pudo iniciar worker_threads watchdog:', err);
      worker = null;
    }
  }

  return {
    getMetrics: (): EventLoopMetrics => {
      const currentMean = roundMs(histogram.mean);
      const currentP99 = roundMs(histogram.percentile(99));
      const currentMax = roundMs(histogram.max);
      return {
        mean: currentMean || snapshot.mean,
        p99: currentP99 || snapshot.p99,
        max: currentMax || snapshot.max,
        watchdogActive: worker !== null,
      };
    },
    stop: async (): Promise<void> => {
      clearInterval(sampleTimer);
      histogram.disable();
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (sharedView) {
        Atomics.store(sharedView, 1, 1);
      }
      if (worker) {
        const w = worker;
        worker = null;
        await w.terminate().catch(() => {});
      }
    },
  };
}
