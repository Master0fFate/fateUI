import { useLayoutEffect, useRef } from 'react';
import type { LiveControlApi, LiveControlState } from '../../../shared/contracts/liveControl';
import { SPEECH_GATE_FRAME_SAMPLES } from '../../../shared/speechGate';
import { startVoiceStream, VoiceStreamFeedQueue } from '../chat/voiceStream';

type Session = LiveControlState['session'];

function offeredCapture(session: Session) {
  if (!session || session.microphone === 'off' || session.phase === 'paused' || session.phase === 'stopped' || session.phase === 'hold') return null;
  return session.capture;
}

export function useLiveControlCapture(api: LiveControlApi | undefined, session: Session): void {
  const attempted = useRef<string | null>(null);
  const id = session?.id;
  const generation = session?.generation;
  const capture = offeredCapture(session);
  const starting = session?.microphone === 'starting';
  const captureId = capture?.id;
  const deviceId = capture?.deviceId;

  useLayoutEffect(() => {
    if (!api || !id || generation === undefined || !captureId || deviceId === undefined || attempted.current === captureId) return;
    const lease = { id, generation, captureId };
    const controller = new AbortController();
    const { signal } = controller;
    let ready = false;
    const lost = () => {
      if (signal.aborted) return;
      controller.abort();
      queue.cancel();
      if (attempted.current === captureId) void api.controlLiveControl({ action: 'capture-lost', ...lease }).catch(() => undefined);
    };
    const queue = new VoiceStreamFeedQueue((audio) => api.feedLiveControl({ ...lease, audio }), lost, null);
    const start = async () => {
      if (signal.aborted) return;
      attempted.current = captureId;
      if (!starting) return lost();
      await startVoiceStream(deviceId, SPEECH_GATE_FRAME_SAMPLES * 3, (pcm) => {
        if (!ready || signal.aborted) return;
        for (let index = 0; index < pcm.length; index++) {
          const sample = pcm[index]!;
          if (Number.isFinite(sample) && Math.abs(sample) > 1) pcm[index] = Math.sign(sample);
        }
        queue.push(pcm);
      }, { signal, onLost: lost });
      if (signal.aborted) return;
      const { session: current } = await api.controlLiveControl({ action: 'capture-ready', ...lease });
      if (signal.aborted) return;
      if (current?.id !== id || current.generation !== generation || current.microphone !== 'on' || offeredCapture(current)?.id !== captureId) {
        lost();
        return;
      }
      ready = true;
    };
    queueMicrotask(() => { void start().catch(lost); });
    return lost;
  }, [api, id, generation, captureId, deviceId]);
}
