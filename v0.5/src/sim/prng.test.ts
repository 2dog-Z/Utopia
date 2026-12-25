import { describe, expect, it } from 'vitest';
import { SeededPRNG } from './prng';

describe('SeededPRNG (sfc32)', () => {
  it('produces identical sequences for identical seeds', () => {
    const a = new SeededPRNG(42);
    const b = new SeededPRNG(42);
    const seqA = Array.from({ length: 10 }, () => a.next());
    const seqB = Array.from({ length: 10 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('restores exact continuation from serialized state', () => {
    const original = new SeededPRNG(2026);
    for (let i = 0; i < 5; i++) original.next();
    const saved = original.getState();

    const restored = SeededPRNG.fromState(saved);
    const tailOrig = Array.from({ length: 8 }, () => original.next());
    const tailRest = Array.from({ length: 8 }, () => restored.next());
    expect(tailRest).toEqual(tailOrig);
  });
});
