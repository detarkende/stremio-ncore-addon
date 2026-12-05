import { errors, type Dispatcher } from 'undici';

const onNetworkDispatch = Symbol('onNetworkDispatch');

type BatchDispatchOptions = Dispatcher.DispatchOptions & {
  [onNetworkDispatch]?: () => void;
};

export function createNetworkTimeout(
  dispatcher: Dispatcher.ComposedDispatcher,
  timeoutMs: number,
) {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timedDispatcher = dispatcher.compose((dispatch) => (options, handler) => {
    const timedOptions: BatchDispatchOptions = {
      ...options,
      [onNetworkDispatch]: () => {
        timeout ??= setTimeout(
          () =>
            controller.abort(new DOMException('The operation timed out', 'TimeoutError')),
          timeoutMs,
        );
      },
    };
    return dispatch(timedOptions, handler);
  });
  return {
    dispatcher: timedDispatcher,
    signal: controller.signal,
    clear: () => clearTimeout(timeout),
  };
}

export function batchInterceptor({
  batchSize,
  delayMs,
}: {
  batchSize: number;
  delayMs: number;
}): Dispatcher.DispatcherComposeInterceptor {
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    !Number.isFinite(delayMs) ||
    delayMs < 0
  ) {
    throw new RangeError(
      'batchSize must be a positive integer and delayMs must be non-negative',
    );
  }

  return (dispatch) => {
    const queue: (() => void)[] = [];
    let active = 0;
    let scheduled = false;

    function schedule(delay: number) {
      if (scheduled || active > 0 || queue.length === 0) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        const batch = queue.splice(0, batchSize);
        active = batch.length;
        for (const start of batch) start();
      }, delay);
    }

    return (options: BatchDispatchOptions, handler) => {
      let target: Dispatcher.DispatchController | undefined;
      let aborted = false;
      let reason: Error | null = null;
      let paused = false;
      let started = false;
      let finished = false;

      const controller: Dispatcher.DispatchController = {
        get aborted() {
          return aborted || (target?.aborted ?? false);
        },
        get reason() {
          return reason ?? target?.reason ?? null;
        },
        get paused() {
          return paused || (target?.paused ?? false);
        },
        get rawHeaders() {
          return target?.rawHeaders;
        },
        get rawTrailers() {
          return target?.rawTrailers;
        },
        pause() {
          paused = true;
          target?.pause();
        },
        resume() {
          paused = false;
          target?.resume();
        },
        abort(error) {
          if (finished || aborted) return;
          aborted = true;
          reason = error ?? new errors.RequestAbortedError();
          if (target) {
            target.abort(reason);
          } else if (!started) {
            const index = queue.indexOf(start);
            if (index !== -1) {
              queue.splice(index, 1);
              finished = true;
              queueMicrotask(() => handler.onResponseError?.(controller, reason!));
            }
          }
        },
      };

      function complete() {
        if (finished) return;
        finished = true;
        active -= 1;
        schedule(delayMs);
      }

      function start() {
        started = true;
        if (aborted) {
          complete();
          handler.onResponseError?.(controller, reason!);
          return;
        }
        try {
          options[onNetworkDispatch]?.();
          dispatch(options, {
            onRequestStart(next) {
              target = next;
              if (paused) next.pause();
              if (aborted) next.abort(reason!);
            },
            onResponseStarted() {
              handler.onResponseStarted?.();
            },
            onResponseStart(_next, status, headers, message) {
              handler.onResponseStart?.(controller, status, headers, message);
            },
            onResponseData(_next, chunk) {
              handler.onResponseData?.(controller, chunk);
            },
            onResponseEnd(_next, trailers) {
              try {
                handler.onResponseEnd?.(controller, trailers);
              } finally {
                complete();
              }
            },
            onResponseError(_next, error) {
              try {
                handler.onResponseError?.(controller, error);
              } finally {
                complete();
              }
            },
            onRequestUpgrade(_next, status, headers, socket) {
              try {
                handler.onRequestUpgrade?.(controller, status, headers, socket);
              } finally {
                complete();
              }
            },
            onBodySent(chunk) {
              handler.onBodySent?.(chunk);
            },
            onRequestSent() {
              handler.onRequestSent?.();
            },
          });
        } catch (error) {
          complete();
          if (error instanceof Error) handler.onResponseError?.(controller, error);
          else throw error;
        }
      }

      queue.push(start);
      handler.onRequestStart?.(controller, null);
      schedule(0);
      return true;
    };
  };
}
