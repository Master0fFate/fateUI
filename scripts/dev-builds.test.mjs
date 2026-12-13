import { describe, expect, it, vi } from 'vitest';
import { createDevelopmentBuildGate } from './dev-builds.mjs';

function fixture() {
  const calls = { launch: vi.fn(), invalidate: vi.fn(), fail: vi.fn() };
  const gate = createDevelopmentBuildGate(calls);
  return { ...gate, ...calls, done: (name) => gate.onEvent(name, { code: 'BUNDLE_END' }) };
}

describe('development build readiness', () => {
  it.each(['renderer', 'main', 'preload'])('launches once when %s is last, ignoring stale or duplicate completions', (last) => {
    const f = fixture();
    const complete = (name) => name === 'renderer' ? f.rendererReady() : f.done(name);
    for (const name of ['main', 'preload', 'renderer']) if (name !== last) complete(name);
    expect(f.ready()).toBe(false);
    expect(f.launch).not.toHaveBeenCalled();
    complete(last);
    complete(last);
    expect(f.ready()).toBe(true);
    expect(f.launch.mock.calls).toEqual([[null]]);
  });

  it('cancels a scheduled restart and waits for both watched builds to recover', () => {
    const f = fixture();
    f.rendererReady(); f.done('main'); f.done('preload');
    f.onEvent('main', { code: 'BUNDLE_START' });
    f.done('main');
    f.onEvent('main', { code: 'BUNDLE_START' });
    f.onEvent('preload', { code: 'BUNDLE_START' });
    f.onEvent('main', { code: 'ERROR', error: new Error('incomplete edit') });
    f.done('preload');
    expect(f.launch.mock.calls).toEqual([[null], ['main']]);
    expect(f.ready()).toBe(false);
    expect(f.invalidate).toHaveBeenCalledTimes(4);
    expect(f.fail).not.toHaveBeenCalled();
    f.onEvent('main', { code: 'BUNDLE_START' }); f.done('main');
    expect(f.launch.mock.calls).toEqual([[null], ['main'], ['main']]);
  });

  it('exits on an initial build failure without launching stale files', () => {
    const f = fixture();
    const error = new Error('missing import');
    f.rendererReady(); f.done('main');
    f.onEvent('preload', { code: 'ERROR', error });
    f.done('preload');
    expect(f.ready()).toBe(false);
    expect(f.fail).toHaveBeenCalledWith(error);
    expect(f.launch).not.toHaveBeenCalled();
  });
});
