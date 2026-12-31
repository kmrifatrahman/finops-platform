import { type AffectedResource, type Level, type Pillar, type Severity } from '@finops/contracts';
import { type BilledCosts, type ResourceCost } from './costs.js';
import { identities, type Identify } from './identity.js';
import { type Area, type AwsInventory, type RegionInventory } from './inventory.js';

/** One resource that fails a check. */
export interface Hit extends Omit<AffectedResource, 'type' | 'arn' | 'context'> {
  /** Overrides the rule's own severity for this resource. */
  severity?: Severity;
  /** Overrides the rule's title, for rules reported per resource. */
  title?: string;
  currency?: string;
}

export interface RuleContext {
  accountId: string;
  now: Date;
  regions: [string, RegionInventory][];
  account: AwsInventory['account'];
  costs: BilledCosts | null;
  cost(resourceId: string): ResourceCost | null;
  identify: Identify;
}

export interface Rule {
  id: string;
  pillar: Pillar;
  severity: Severity;
  effort: Level;
  risk: Level;
  confidence: Level;
  /** Areas the check depends on. Where one could not be read, the check does not guess. */
  needs: Area[];
  /** each: one recommendation per resource; together: one for all of them. */
  report: 'each' | 'together';
  title(hits: Hit[]): string;
  why: string;
  /** The exact test, in plain words. */
  check: string;
  steps: string[];
  command?: (hits: Hit[], accountId: string) => string | null;
  find(ctx: RuleContext): Hit[];
}

export interface Finding {
  /** Stable across scans: the rule, plus the resource for rules reported per resource. */
  key: string;
  ruleId: string;
  pillar: Pillar;
  severity: Severity;
  effort: Level;
  risk: Level;
  confidence: Level;
  title: string;
  why: string;
  check: string;
  steps: string[];
  command: string | null;
  monthlySaving: number | null;
  currency: string | null;
  resourceCount: number;
  resources: AffectedResource[];
}

export interface Evaluation {
  findings: Finding[];
  checksRun: number;
  /** Rules whose data was incomplete: their earlier findings must not be marked as fixed. */
  incompleteRules: string[];
}

export const MAX_RESOURCES = 1000;

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const cents = (n: number) => Math.round(n * 100) / 100;

/** Adds up the known savings; null when none is known. */
export function sumSavings(hits: { saving: number | null }[]): number | null {
  const known = hits.flatMap((h) => (h.saving === null ? [] : [h.saving]));
  return known.length === 0 ? null : cents(known.reduce((a, b) => a + b, 0));
}

/** Runs every rule over one inventory. Pure: the same input always gives the same output. */
export function evaluate(
  rules: readonly Rule[],
  inventory: AwsInventory,
  costs: BilledCosts | null,
): Evaluation {
  const findings: Finding[] = [];
  const incompleteRules: string[] = [];
  let checksRun = 0;
  const identify = identities(inventory);

  for (const rule of rules) {
    const gaps = inventory.gaps.filter((g) => rule.needs.includes(g.area));
    if (gaps.length > 0) incompleteRules.push(rule.id);
    const blocking = gaps.filter((g) => !g.partial);
    if (blocking.some((g) => g.region === null)) continue;
    const unread = new Set(blocking.map((g) => g.region));
    checksRun += 1;

    const hits = rule
      .find({
        accountId: inventory.accountId,
        now: new Date(inventory.takenAt),
        regions: Object.entries(inventory.regions)
          .filter(([region]) => !unread.has(region))
          .sort(([a], [b]) => a.localeCompare(b)),
        account: inventory.account,
        costs,
        cost: (id) => costs?.byResource.get(id) ?? null,
        identify,
      })
      .map((h) => ({ ...h, saving: h.saving === null ? null : cents(Math.max(0, h.saving)) }))
      .sort((a, b) => (b.saving ?? 0) - (a.saving ?? 0) || a.id.localeCompare(b.id));
    if (hits.length === 0) continue;

    const groups = rule.report === 'together' ? [hits] : hits.map((h) => [h]);
    for (const group of groups) {
      const [first] = group;
      if (!first) continue;
      const saving = sumSavings(group);
      findings.push({
        key: rule.report === 'together' ? rule.id : `${rule.id}:${first.id}`,
        ruleId: rule.id,
        pillar: rule.pillar,
        severity: group
          .map((h) => h.severity ?? rule.severity)
          .reduce((a, b) => (SEVERITY_ORDER[b] < SEVERITY_ORDER[a] ? b : a)),
        effort: rule.effort,
        risk: rule.risk,
        confidence: rule.confidence,
        title: (rule.report === 'each' ? first.title : undefined) ?? rule.title(group),
        why: rule.why,
        check: rule.check,
        steps: rule.steps,
        command: rule.command?.(group, inventory.accountId) ?? null,
        monthlySaving: saving,
        currency: saving === null ? null : (first.currency ?? costs?.currency ?? null),
        resourceCount: group.length,
        resources: group.slice(0, MAX_RESOURCES).map(({ id, name, region, note, saving: s }) => {
          const known = identify(id, region);
          return {
            id,
            name: name ?? known?.name ?? null,
            region,
            note,
            saving: s,
            type: known?.type ?? null,
            arn: known?.arn ?? null,
            context: known?.context ?? null,
          };
        }),
      });
    }
  }
  return { findings, checksRun, incompleteRules };
}

/**
 * Total saving of several recommendations. Two of them can be about the same resource (delete it,
 * or make it smaller); only one can be done, so each resource counts once, with its best saving.
 */
export function totalSaving(
  items: { monthlySaving: number | null; resources: { id: string; saving: number | null }[] }[],
): number {
  const best = new Map<string, number>();
  let beyondList = 0;
  for (const item of items) {
    let listed = 0;
    for (const r of item.resources) {
      if (r.saving === null) continue;
      listed += r.saving;
      best.set(r.id, Math.max(best.get(r.id) ?? 0, r.saving));
    }
    beyondList += Math.max(0, (item.monthlySaving ?? 0) - listed);
  }
  return cents([...best.values()].reduce((a, b) => a + b, 0) + beyondList);
}
