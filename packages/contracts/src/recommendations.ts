import { z } from 'zod';

/** BullMQ queue for account scans, shared by the API (Scan now) and the worker (ADR-023). */
export const SCAN_QUEUE = 'scans';
export const SCAN_CONNECTION_JOB = 'scan-connection';
export const SCAN_JOB_ATTEMPTS = 2;
export const SCAN_JOB_BACKOFF_MS = 30_000;

/** Job payload. The run row (scan_runs) is created first; the job id is the run id. */
export const scanConnectionJobSchema = z.object({ runId: z.uuid() });
export type ScanConnectionJob = z.infer<typeof scanConnectionJobSchema>;

/** The six pillars of the AWS Well-Architected Framework. */
export const PILLARS = [
  'cost',
  'security',
  'reliability',
  'performance',
  'operations',
  'sustainability',
] as const;
export const pillarSchema = z.enum(PILLARS);
export type Pillar = z.infer<typeof pillarSchema>;
export const PILLAR_LABELS: Record<Pillar, string> = {
  cost: 'Cost optimisation',
  security: 'Security',
  reliability: 'Reliability',
  performance: 'Performance efficiency',
  operations: 'Operational excellence',
  sustainability: 'Sustainability',
};

/** Most urgent first. */
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const severitySchema = z.enum(SEVERITIES);
export type Severity = z.infer<typeof severitySchema>;
export const levelSchema = z.enum(['low', 'medium', 'high']);
export type Level = z.infer<typeof levelSchema>;

export const RECOMMENDATION_STATUSES = [
  'open',
  'accepted',
  'snoozed',
  'dismissed',
  'implemented',
  /** Set only by a scan that no longer finds the problem. */
  'resolved',
] as const;
export const recommendationStatusSchema = z.enum(RECOMMENDATION_STATUSES);
export type RecommendationStatus = z.infer<typeof recommendationStatusSchema>;

/** Money as a decimal string, like the cost endpoints. */
const money = z.string().regex(/^-?\d+(\.\d+)?$/);
const timestamp = z.iso.datetime({ offset: true });

export const affectedResourceSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  region: z.string().nullable(),
  /** What the scan saw, e.g. "Average CPU 2%, highest 9%, over 14 days". */
  note: z.string(),
  saving: z.number().nullable(),
  // Missing in results stored by scans before 2027; the next scan fills them in.
  /** Plain-language kind, e.g. "Server (EC2)". */
  type: z.string().nullable().default(null),
  arn: z.string().nullable().default(null),
  /** What it belongs to, e.g. "Attached to web-1". */
  context: z.string().nullable().default(null),
});
export type AffectedResource = z.infer<typeof affectedResourceSchema>;

export const recommendationSchema = z.object({
  id: z.uuid(),
  connectionId: z.uuid(),
  /** The cloud account: the name people gave the connection, and the provider's own number. */
  account: z.object({ name: z.string(), id: z.string().nullable() }),
  /** Empty for account-wide findings. */
  regions: z.array(z.string()),
  /** The first few affected resources, so a list can name them. */
  topResources: z.array(affectedResourceSchema.pick({ id: true, name: true, context: true })),
  ruleId: z.string(),
  pillar: pillarSchema,
  title: z.string(),
  severity: severitySchema,
  effort: levelSchema,
  risk: levelSchema,
  confidence: levelSchema,
  status: recommendationStatusSchema,
  /** Null when there is no saving or it cannot be worked out from the bill. */
  monthlySaving: money.nullable(),
  currency: z.string().nullable(),
  resourceCount: z.number().int().nonnegative(),
  firstSeenAt: timestamp,
  lastSeenAt: timestamp,
  snoozedUntil: timestamp.nullable(),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

/** How many affected resources a recommendation's details list. */
export const MAX_RESOURCES_SHOWN = 200;

export const recommendationDetailSchema = recommendationSchema.extend({
  why: z.string(),
  /** The exact test the scan applied, so anyone can repeat it. */
  check: z.string(),
  steps: z.array(z.string()),
  command: z.string().nullable(),
  /** At most MAX_RESOURCES_SHOWN; resourceCount has the full number. */
  resources: z.array(affectedResourceSchema),
  statusNote: z.string().nullable(),
  statusChangedAt: timestamp.nullable(),
});
export type RecommendationDetail = z.infer<typeof recommendationDetailSchema>;

export const scanGapSchema = z.object({
  /** What could not be read, in plain words, e.g. "Databases". */
  area: z.string(),
  /** Empty for account-wide settings. */
  regions: z.array(z.string()),
  reason: z.string(),
});
export type ScanGap = z.infer<typeof scanGapSchema>;

export const scanRunSchema = z.object({
  id: z.uuid(),
  connectionId: z.uuid(),
  trigger: z.enum(['schedule', 'manual']),
  source: z.enum(['sample', 'cloud']).nullable(),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']),
  resourcesScanned: z.number().int().nonnegative(),
  checksRun: z.number().int().nonnegative(),
  regionsScanned: z.number().int().nonnegative(),
  gaps: z.array(scanGapSchema),
  error: z.string().nullable(),
  createdAt: timestamp,
  finishedAt: timestamp.nullable(),
});
export type ScanRun = z.infer<typeof scanRunSchema>;

export const recommendationListSchema = z.object({
  recommendations: z.array(recommendationSchema),
  /** Open and accepted savings per currency; a resource counts once, with its largest saving. */
  savings: z.array(z.object({ currency: z.string(), monthly: money })),
  /** The newest scan of each AWS connection that has one. */
  scans: z.array(
    scanRunSchema.extend({ connectionName: z.string(), accountId: z.string().nullable() }),
  ),
  /** AWS connections that can be scanned. */
  scannableConnections: z.number().int().nonnegative(),
});
export type RecommendationList = z.infer<typeof recommendationListSchema>;

export const requestScansResultSchema = z.object({ queued: z.number().int().nonnegative() });
export type RequestScansResult = z.infer<typeof requestScansResultSchema>;

export const MAX_SNOOZE_DAYS = 365;
/** What a person may set; `resolved` is left to the scan. */
export const updateRecommendationSchema = z
  .object({
    status: recommendationStatusSchema.exclude(['resolved']),
    note: z.string().trim().max(500).optional(),
    snoozeDays: z.number().int().min(1).max(MAX_SNOOZE_DAYS).optional(),
  })
  .refine((v) => (v.status === 'snoozed') === (v.snoozeDays !== undefined), {
    path: ['snoozeDays'],
    error: 'Give a number of days when snoozing, and only then',
  });
export type UpdateRecommendation = z.infer<typeof updateRecommendationSchema>;
