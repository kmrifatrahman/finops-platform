import { type Rule } from '../engine.js';
import { costRules } from './cost.js';
import {
  operationsRules,
  performanceRules,
  reliabilityRules,
  sustainabilityRules,
} from './operations.js';
import { securityRules } from './security.js';

/** Every check, grouped by Well-Architected pillar. */
export const AWS_RULES: readonly Rule[] = [
  ...costRules,
  ...securityRules,
  ...reliabilityRules,
  ...performanceRules,
  ...operationsRules,
  ...sustainabilityRules,
];
