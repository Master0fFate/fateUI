import { BACKGROUND_EFFECTS, backgroundDensity, isBackgroundEffect, type BackgroundDensities, type BackgroundEffect } from '../../shared/dither';
import { BACKGROUND_RENDER_VERSION } from './dither';

export interface BackgroundImage {
  /** Rendered effect output. */
  image: Blob;
  source?: Blob;
  renderVersion?: number;
  /** Absent = legacy mono mask. */
  effect?: BackgroundEffect;
  name: string;
  opacity: number;
  densities?: BackgroundDensities;
}

const validPng = (value: unknown): value is Blob => value instanceof Blob && value.type === 'image/png' && value.size > 0 && value.size <= 8 * 1024 * 1024;

const databaseName = 'fate-appearance-assets';
const storeName = 'background';
const key = 'current';
const sourceKey = 'source';
const strengthKey = 'strength';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
    request.onerror = () => reject(new Error('Local background storage is unavailable.'));
    request.onblocked = () => { blocked = true; reject(new Error('Close other Fate UI windows and try again.')); };
  });
}

export async function loadBackground(): Promise<BackgroundImage | null> {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const request = store.get(key);
      const original = store.get(sourceKey);
      const strength = store.get(strengthKey);
      transaction.oncomplete = () => {
        const value = request.result as Partial<BackgroundImage> | undefined;
        if (!value || (value.effect !== undefined && !isBackgroundEffect(value.effect))
          || typeof value.name !== 'string' || value.name.length > 160) return resolve(null);
        const current = (value.renderVersion ?? 0) >= 2;
        const source = value.source ?? (current ? original.result : undefined);
        const image = current && (value.effect === 'original' || value.effect === 'scanlines') ? source : value.image;
        const opacity = current && strength.result !== undefined ? strength.result : value.opacity;
        if (!validPng(image) || (source !== undefined && !validPng(source)) || typeof opacity !== 'number'
          || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) return resolve(null);
        const densities: BackgroundDensities = {};
        for (const effect of BACKGROUND_EFFECTS) {
          if (value.densities?.[effect] !== undefined) densities[effect] = backgroundDensity(effect, value.densities);
        }
        resolve({ ...value, densities, image, name: value.name, opacity, ...(source ? { source } : {}) });
      };
      transaction.onerror = () => reject(new Error('The saved background could not be read.'));
      transaction.onabort = () => reject(new Error('Reading the background was interrupted.'));
    });
  } finally { database.close(); }
}

export async function saveBackground(value: BackgroundImage | null, previous: BackgroundImage | null): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      if (!value) {
        store.delete(key);
        store.delete(sourceKey);
        store.delete(strengthKey);
      } else if (previous?.renderVersion === BACKGROUND_RENDER_VERSION && previous.image === value.image
        && previous.effect === value.effect && previous.source === value.source && previous.densities === value.densities) {
        store.put(value.opacity, strengthKey);
      } else {
        const { source, image, ...display } = value;
        store.put(source && (value.effect === 'original' || value.effect === 'scanlines') ? display : { ...display, image }, key);
        store.delete(strengthKey);
        if (!source) store.delete(sourceKey);
        else if ((previous?.renderVersion ?? 0) < 2 || previous?.source !== source) store.put(source, sourceKey);
      }
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(new Error('The background could not be saved. Local storage may be full.'));
      transaction.onabort = () => reject(new Error('Saving the background was interrupted.'));
    });
  } finally { database.close(); }
}
