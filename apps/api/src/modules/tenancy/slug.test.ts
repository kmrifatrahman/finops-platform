import { describe, expect, it } from 'vitest';
import { slugify, withRandomSuffix } from './slug.js';

describe('slugify', () => {
  it.each([
    ['Acme Corp', 'acme-corp'],
    ['  Globex (EU) Ltd. ', 'globex-eu-ltd'],
    ['Café Zürich', 'cafe-zurich'],
    ['!!!', 'org'],
    ['a'.repeat(60), 'a'.repeat(40)],
  ])('%s → %s', (name, slug) => {
    expect(slugify(name)).toBe(slug);
  });

  it('adds a random hex suffix', () => {
    expect(withRandomSuffix('acme')).toMatch(/^acme-[0-9a-f]{6}$/);
  });
});
