import { type Hit, type RuleContext } from './engine.js';
import { type RegionInventory } from './inventory.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const daysSince = (iso: string | null, now: Date): number =>
  iso ? Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS) : 0;

export const count = (n: number, one: string, many = `${one}s`) =>
  `${String(n)} ${n === 1 ? one : many}`;

export const gigabytes = (bytes: number) => {
  const gb = bytes / 1024 ** 3;
  return gb >= 10 ? `${String(Math.round(gb))} GB` : `${gb.toFixed(1)} GB`;
};

/** Collects hits over every region that could be read. */
export function perRegion(
  ctx: RuleContext,
  find: (data: RegionInventory, region: string) => Omit<Hit, 'region'>[],
): Hit[] {
  return ctx.regions.flatMap(([region, data]) => find(data, region).map((h) => ({ ...h, region })));
}

/** Regions that hold servers, disks or databases; settings elsewhere matter less. */
export const isActive = (r: RegionInventory) =>
  r.instances.length + r.volumes.length + r.databases.length > 0;

/**
 * A value for a copy-and-paste command. Names come from the customer's account and are untrusted:
 * anything with characters a shell could act on is replaced by a placeholder.
 */
export const arg = (value: string | null, placeholder: string) =>
  value && /^[A-Za-z0-9][\w+=,.@:/#-]*$/.test(value) ? value : `<${placeholder}>`;

/** One command per hit, for at most `max` hits. */
export function commands(hits: Hit[], line: (hit: Hit) => string, max = 20): string {
  const shown = hits.slice(0, max).map(line);
  if (hits.length > max) shown.push(`# …and ${String(hits.length - max)} more, listed above`);
  return shown.join('\n');
}

export const regionArg = (hit: Hit) => `--region ${arg(hit.region, 'region')}`;

/** Adds known amounts; null when none is known. */
export const sumOrNull = (amounts: (number | null)[]): number | null => {
  const known = amounts.filter((a) => a !== null);
  return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
};
