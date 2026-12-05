import { describe, expect, it } from 'vitest';
import manifest from '../../package.json';
import { releaseMetadata } from './releaseMetadata';

describe('application release metadata', () => {
  it('exposes the manifest machine version and display title', () => {
    expect(releaseMetadata).toStrictEqual({
      version: manifest.version,
      displayVersion: `V${manifest.version}`,
    });
  });
});
