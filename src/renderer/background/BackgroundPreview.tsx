import { useEffect, useRef } from 'react';
import type { BackgroundEffect } from '../../shared/dither';
import BackgroundWorker from './dither.worker?worker';

interface Props {
  source: Blob;
  effect: BackgroundEffect;
  density: number;
  opacity: number;
}

export function BackgroundPreview({ source, effect, density, opacity }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const request = useRef<((value: number) => void) | null>(null);

  useEffect(() => {
    const target = canvas.current;
    const context = target?.getContext('bitmaprenderer');
    if (!target || !context) return;
    const worker = new BackgroundWorker();
    const ink = getComputedStyle(target).color;
    let drawing = false;
    let latest = 0;
    let sent = 0;
    const render = (value: number) => {
      latest = value;
      if (drawing || sent === value) return;
      sent = value;
      drawing = true;
      worker.postMessage({ preview: true, blob: source, effect, density: value, ink });
    };
    worker.onmessage = ({ data }: MessageEvent<ImageBitmap | { error: string }>) => {
      if ('error' in data) return;
      if (target.width !== data.width || target.height !== data.height) {
        target.width = data.width;
        target.height = data.height;
      }
      context.transferFromImageBitmap(data);
      target.dataset.rendered = String(sent);
      drawing = false;
      render(latest);
    };
    request.current = render;
    return () => {
      request.current = null;
      worker.terminate();
    };
  }, [source, effect]);

  useEffect(() => { request.current?.(density); }, [density, effect, source]);
  return <canvas className="background-live" aria-hidden="true" ref={canvas} style={{ opacity }} />;
}
