import { type ConnectionResourceCosts } from '@finops/analytics';
import { type BilledCosts, type ResourceCost } from '@finops/recommendations';

/**
 * Bills name some EC2 resources by ARN ("arn:aws:ec2:…:snapshot/snap-1") and others by ID, while the
 * scan knows IDs. EC2 IDs are unique, so both names lead to the same cost.
 */
export function billedCosts(rows: ConnectionResourceCosts | null): BilledCosts | null {
  if (!rows) return null;
  const byResource = new Map<string, ResourceCost>();
  const add = (id: string, cost: ResourceCost) => {
    const known = byResource.get(id);
    byResource.set(
      id,
      known
        ? {
            total: known.total + cost.total,
            computeOnDemand: known.computeOnDemand + cost.computeOnDemand,
            computeCommitted: known.computeCommitted + cost.computeCommitted,
          }
        : cost,
    );
  };
  for (const { id, ...cost } of rows.resources) {
    add(/^arn:aws[\w-]*:ec2:/.test(id) ? (id.split('/').pop() ?? id) : id, cost);
  }
  return { currency: rows.currency, byResource, unusedCommitments: rows.unusedCommitments };
}
