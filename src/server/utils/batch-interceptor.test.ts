import { createServer, type Server, type ServerResponse } from 'node:http';

import type * as undici from 'undici';
import type { Dispatcher } from 'undici';

import { batchInterceptor } from './batch-interceptor';
import { createCacheAgent } from './undici';

describe('batchInterceptor', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for the whole batch to settle before delaying the next batch', async () => {
    vi.useFakeTimers();
    const handlers: Dispatcher.DispatchHandler[] = [];
    const dispatch = vi.fn(
      (_options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => {
        handlers.push(handler);
        return true;
      },
    );
    const batchedDispatch = batchInterceptor({ batchSize: 2, delayMs: 200 })(dispatch);
    const opts = { path: '/', method: 'GET' };
    const responseHandlers = Array.from({ length: 3 }, () => ({
      onRequestStart: vi.fn(),
      onResponseEnd: vi.fn(),
      onResponseError: vi.fn(),
    }));
    for (const handler of responseHandlers) batchedDispatch(opts, handler);

    await vi.advanceTimersByTimeAsync(0);
    expect(dispatch).toHaveBeenCalledTimes(2);

    const controller = responseHandlers[0].onRequestStart.mock
      .calls[0][0] as Dispatcher.DispatchController;
    handlers[0].onResponseEnd?.(controller, {});
    await vi.advanceTimersByTimeAsync(500);
    expect(dispatch).toHaveBeenCalledTimes(2);
    handlers[1].onResponseError?.(controller, new Error('failed'));
    await vi.advanceTimersByTimeAsync(199);
    expect(dispatch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(responseHandlers[1].onResponseError).toHaveBeenCalledOnce();
    handlers[2].onResponseEnd?.(controller, {});
  });

  it('removes an aborted queued request without dispatching it', async () => {
    vi.useFakeTimers();
    const handlers: Dispatcher.DispatchHandler[] = [];
    const dispatch = vi.fn(
      (_options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) => {
        handlers.push(handler);
        return true;
      },
    );
    const batchedDispatch = batchInterceptor({ batchSize: 1, delayMs: 200 })(dispatch);
    const first = { onRequestStart: vi.fn(), onResponseEnd: vi.fn() };
    const cancelled = { onRequestStart: vi.fn(), onResponseError: vi.fn() };
    const next = { onRequestStart: vi.fn(), onResponseEnd: vi.fn() };
    const opts = { path: '/', method: 'GET' };
    batchedDispatch(opts, first);
    batchedDispatch(opts, cancelled);
    batchedDispatch(opts, next);
    await vi.advanceTimersByTimeAsync(0);
    const queuedController = cancelled.onRequestStart.mock
      .calls[0][0] as Dispatcher.DispatchController;
    queuedController.abort(new Error('cancelled'));
    await vi.advanceTimersByTimeAsync(0);
    expect(cancelled.onResponseError).toHaveBeenCalledOnce();
    const controller = first.onRequestStart.mock
      .calls[0][0] as Dispatcher.DispatchController;
    handlers[0].onResponseEnd?.(controller, {});
    await vi.advanceTimersByTimeAsync(200);
    expect(dispatch).toHaveBeenCalledTimes(2);
    handlers[1].onResponseEnd?.(controller, {});
  });

  it('serves cache hits and cancels queued requests while a network batch is blocked', async () => {
    let server: Server | undefined;
    let blockedResponse: ServerResponse | undefined;
    let releaseStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });
    let requests = 0;
    server = createServer((request, response) => {
      requests += 1;
      if (request.url === '/blocked') {
        blockedResponse = response;
        releaseStarted?.();
      } else {
        response.writeHead(200, { 'cache-control': 'public, max-age=60' });
        response.end('cached');
      }
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing server address');
    const origin = `http://127.0.0.1:${address.port}`;
    const agent = createCacheAgent(
      { methods: ['GET'], cacheByDefault: 60_000 },
      { maxRetries: 2 },
      [batchInterceptor({ batchSize: 1, delayMs: 500 })],
    );
    const { fetch } = await vi.importActual<typeof undici>('undici');
    let blocked: Promise<undici.Response> | undefined;
    try {
      expect(await (await fetch(`${origin}/cached`, { dispatcher: agent })).text()).toBe(
        'cached',
      );
      blocked = fetch(`${origin}/blocked`, { dispatcher: agent });
      await started;
      const cached = fetch(`${origin}/cached`, { dispatcher: agent }).then((response) =>
        response.text(),
      );
      const result = await Promise.race([
        cached,
        new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 250)),
      ]);
      expect(result).toBe('cached');
      const abortController = new AbortController();
      const queued = fetch(`${origin}/queued`, {
        dispatcher: agent,
        signal: abortController.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      abortController.abort();
      await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
      expect(requests).toBe(2);
    } finally {
      blockedResponse?.end('done');
      if (blocked) await (await blocked).text();
      await agent.close();
      await new Promise<void>((resolve, reject) =>
        server!.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});
