import { type DependencyName } from '@finops/contracts';

/** A readiness probe for one external dependency. Resolves when healthy, rejects otherwise. */
export interface DependencyCheck {
  name: DependencyName;
  check: () => Promise<void>;
}
