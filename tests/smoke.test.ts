import { describe, expect, it } from 'vitest';
import { ENGINE_VERSION, engineInfo } from '../src/engine/index';

describe('scaffold smoke test', () => {
  it('exposes engine info', () => {
    const info = engineInfo();
    expect(info.name).toBe('sparkmaze-engine');
    expect(info.version).toBe(ENGINE_VERSION);
  });

  it('has a valid semver version string', () => {
    expect(ENGINE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});