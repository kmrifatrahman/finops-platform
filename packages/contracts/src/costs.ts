import { z } from 'zod';

/** Money as a decimal string, so no precision is lost on the way to the browser. */
const money = z.string().regex(/^-?\d+(\.\d+)?$/);

export const COST_BREAKDOWNS = ['service', 'region', 'account'] as const;
export type CostBreakdown = (typeof COST_BREAKDOWNS)[number];

const breakdownRowSchema = z.object({
  /** Service name, region or account ID; empty when the bill does not say. */
  name: z.string(),
  current: money,
  previous: money,
});
export type CostBreakdownRow = z.infer<typeof breakdownRowSchema>;

/** Costs in one billing currency (currencies are never added up here). */
export const currencyCostsSchema = z.object({
  currency: z.string(),
  /** Billing months with data, oldest first; the last one is the current month. */
  months: z
    .array(
      z.object({
        /** First day of the billing month. */
        period: z.iso.date(),
        /** What the provider bills. */
        billed: money,
        /** Commitments spread over the usage they cover. */
        effective: money,
      }),
    )
    .min(1),
  /** Effective cost per day of the shown months, oldest first. */
  daily: z.array(z.object({ date: z.iso.date(), effective: money })),
  /** Billed cost of the current and the previous month, largest first. */
  breakdowns: z.object({
    service: z.array(breakdownRowSchema),
    region: z.array(breakdownRowSchema),
    account: z.array(breakdownRowSchema),
  }),
});
export type CurrencyCosts = z.infer<typeof currencyCostsSchema>;

export const costSummarySchema = z.object({ currencies: z.array(currencyCostsSchema) });
export type CostSummary = z.infer<typeof costSummarySchema>;
