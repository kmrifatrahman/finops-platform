import { type ConnectionStatus } from '@finops/contracts';
import { Badge } from '@/components/ui/badge';

const STATUS: Record<
  ConnectionStatus,
  { label: string; variant: 'secondary' | 'success' | 'destructive' | 'outline' }
> = {
  pending: { label: 'Waiting for setup', variant: 'secondary' },
  healthy: { label: 'Healthy', variant: 'success' },
  error: { label: 'Needs attention', variant: 'destructive' },
  disabled: { label: 'Disabled', variant: 'outline' },
};

export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  const s = STATUS[status];
  return <Badge variant={s.variant}>{s.label}</Badge>;
}
