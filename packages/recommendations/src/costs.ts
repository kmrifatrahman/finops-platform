/** What the customer really paid over the last 30 days, from their own bill. */
export interface ResourceCost {
  total: number;
  /** Server hours paid on demand: this stops when the server stops. */
  computeOnDemand: number;
  /** Server hours covered by a reservation or savings plan: paid for whether used or not. */
  computeCommitted: number;
}

export interface UnusedCommitment {
  id: string;
  description: string;
  service: string;
  region: string | null;
  /** Paid for unused hours in `period`. */
  cost: number;
  /** First day of the billing month (YYYY-MM-DD). */
  period: string;
}

export interface BilledCosts {
  currency: string;
  byResource: ReadonlyMap<string, ResourceCost>;
  unusedCommitments: UnusedCommitment[];
}
