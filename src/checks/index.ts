import type { GuardRule, RuleId, RuleMetadata } from "../types.js";
import { brokenImportsRule } from "./broken-imports.js";
import { debugLogsRule } from "./debug-logs.js";
import { emptyCatchRule } from "./empty-catch.js";
import { hardcodedSecretsRule } from "./hardcoded-secrets.js";
import { unusedDepsRule } from "./unused-deps.js";

export const ALL_RULES: readonly GuardRule[] = [
  brokenImportsRule,
  emptyCatchRule,
  hardcodedSecretsRule,
  debugLogsRule,
  unusedDepsRule,
] as const;

export const RULES_BY_ID: Record<RuleId, GuardRule> = {
  "broken-imports": brokenImportsRule,
  "empty-catch": emptyCatchRule,
  "hardcoded-secrets": hardcodedSecretsRule,
  "debug-logs": debugLogsRule,
  "unused-deps": unusedDepsRule,
};

export function listRuleMetadata(): RuleMetadata[] {
  return ALL_RULES.map((r) => ({ ...r.meta }));
}

export {
  brokenImportsRule,
  emptyCatchRule,
  hardcodedSecretsRule,
  debugLogsRule,
  unusedDepsRule,
};
