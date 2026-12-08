const refreshes = new WeakMap<object, Promise<void>>();

export function withModelRuntimeRefresh<T>(runtime: object, refresh: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const previous = refreshes.get(runtime) ?? Promise.resolve();
  const result = previous.then(() => {
    signal?.throwIfAborted();
    return refresh();
  });
  const tail = result.then(() => undefined, () => undefined);
  refreshes.set(runtime, tail);
  void tail.then(() => {
    if (refreshes.get(runtime) === tail) refreshes.delete(runtime);
  });
  if (!signal) return result;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void result.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}
