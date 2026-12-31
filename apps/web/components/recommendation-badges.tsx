import { type RecommendationStatus, type Severity } from '@finops/contracts';
import { Badge } from '@/components/ui/badge';

type Variant = 'secondary' | 'success' | 'destructive' | 'warning' | 'outline';

const SEVERITY: Record<Severity, { label: string; variant: Variant }> = {
  critical: { label: 'Critical', variant: 'destructive' },
  high: { label: 'High', variant: 'warning' },
  medium: { label: 'Medium', variant: 'secondary' },
  low: { label: 'Low', variant: 'outline' },
};
export const STATUS: Record<RecommendationStatus, { label: string; variant: Variant }> = {
  open: { label: 'Open', variant: 'secondary' },
  accepted: { label: 'Accepted', variant: 'warning' },
  snoozed: { label: 'Snoozed', variant: 'outline' },
  dismissed: { label: 'Dismissed', variant: 'outline' },
  implemented: { label: 'Done, waiting for a scan', variant: 'secondary' },
  resolved: { label: 'Fixed', variant: 'success' },
};

export const SeverityBadge = ({ severity }: { severity: Severity }) => (
  <Badge variant={SEVERITY[severity].variant}>{SEVERITY[severity].label}</Badge>
);
export const StatusBadge = ({ status }: { status: RecommendationStatus }) => (
  <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge>
);
