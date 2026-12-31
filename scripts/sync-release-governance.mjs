#!/usr/bin/env node
/**
 * Repo-as-code GitHub release governance verifier and synchronizer.
 *
 * Manages and verifies the `release` deployment environment (required reviewers
 * and `v*` custom tag deployment policy) and the `v*` tag immutability ruleset
 * (`deletion` and `non_fast_forward`) declared in `.github/release-governance.json`.
 *
 * Uses only Node.js built-in modules and global `fetch` (no runtime dependencies).
 *
 * Usage:
 *   node scripts/sync-release-governance.mjs --check [options]
 *   node scripts/sync-release-governance.mjs --apply [options]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_POLICY_PATH = path.join(REPO_ROOT, ".github", "release-governance.json");
const DEFAULT_API_BASE_URL = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";

export function printHelp() {
  console.log(`Usage: node scripts/sync-release-governance.mjs <--check|--apply> [options]

Modes (mutually exclusive, one required):
  --check                   Read-only verification against live GitHub repository settings.
  --apply                   Idempotently create or update the release environment and v* tag ruleset.

Options:
  --repo <owner/repo>       Target repository (defaults to GH_REPO / GITHUB_REPOSITORY / policy repository).
  --policy <path>           Path to policy JSON (default: .github/release-governance.json).
  --api-base-url <url>      GitHub REST API base URL (default: GITHUB_API_URL or https://api.github.com).
  --json                    Emit machine-readable JSON output.
  -h, --help                Show this help message.

Authentication:
  Checks RELEASE_GOVERNANCE_TOKEN, GH_TOKEN, GITHUB_TOKEN, then falls back to \`gh auth token\`.
  - --check requires a token with Administration: read on the target repository.
  - --apply requires a token with Administration: write (or admin gh CLI session).`);
}

export function parseArgs(argv) {
  let mode = null;
  let repo = null;
  let policyPath = DEFAULT_POLICY_PATH;
  let apiBaseUrl = process.env.GITHUB_API_URL || DEFAULT_API_BASE_URL;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") {
      if (mode && mode !== "check") {
        throw new Error("Cannot specify both --check and --apply.");
      }
      mode = "check";
    } else if (arg === "--apply") {
      if (mode && mode !== "apply") {
        throw new Error("Cannot specify both --check and --apply.");
      }
      mode = "apply";
    } else if (arg === "--repo") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --repo.");
      }
      repo = argv[i + 1];
      i += 1;
    } else if (arg === "--policy") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --policy.");
      }
      policyPath = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (arg === "--api-base-url") {
      if (i + 1 >= argv.length) {
        throw new Error("Missing value for --api-base-url.");
      }
      apiBaseUrl = argv[i + 1];
      i += 1;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "-h" || arg === "--help") {
      help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!help && !mode) {
    throw new Error("Specify either --check or --apply (use --help for usage).");
  }

  return {
    mode,
    repo,
    policyPath,
    apiBaseUrl: apiBaseUrl.replace(/\/+$/, ""),
    json,
    help,
  };
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Policy field "${fieldName}" must be a non-empty string.`);
  }
}

export function validatePolicy(policy) {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    throw new Error("Policy file must contain a JSON object.");
  }

  assertNonEmptyString(policy.repository, "repository");
  if (!/^[^/\s]+\/[^/\s]+$/.test(policy.repository)) {
    throw new Error(`Policy field "repository" must be in "owner/repo" format.`);
  }

  const env = policy.environment;
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    throw new Error(`Policy field "environment" must be an object.`);
  }
  assertNonEmptyString(env.name, "environment.name");
  if (
    env.waitTimer !== undefined &&
    (!Number.isInteger(env.waitTimer) || env.waitTimer < 0 || env.waitTimer > 43200)
  ) {
    throw new Error(`Policy field "environment.waitTimer" must be an integer between 0 and 43200.`);
  }
  if (typeof env.preventSelfReview !== "boolean") {
    throw new Error(`Policy field "environment.preventSelfReview" must be a boolean.`);
  }
  if (!Array.isArray(env.reviewers) || env.reviewers.length === 0) {
    throw new Error(`Policy field "environment.reviewers" must be a non-empty array.`);
  }
  if (env.reviewers.length > 6) {
    throw new Error(`Policy field "environment.reviewers" cannot exceed 6 reviewers.`);
  }

  for (let i = 0; i < env.reviewers.length; i += 1) {
    const reviewer = env.reviewers[i];
    if (!reviewer || typeof reviewer !== "object" || Array.isArray(reviewer)) {
      throw new Error(`Policy field "environment.reviewers[${i}]" must be an object.`);
    }
    if (reviewer.type !== "User" && reviewer.type !== "Team") {
      throw new Error(`Policy field "environment.reviewers[${i}].type" must be "User" or "Team".`);
    }
    const hasHandle = typeof reviewer.handle === "string" && reviewer.handle.trim().length > 0;
    const hasId = Number.isInteger(reviewer.id) && reviewer.id > 0;
    if (!hasHandle && !hasId) {
      throw new Error(
        `Policy field "environment.reviewers[${i}]" must specify a non-empty "handle" and/or positive integer "id".`,
      );
    }
    if (reviewer.id !== undefined && reviewer.id !== null && !hasId) {
      throw new Error(
        `Policy field "environment.reviewers[${i}].id" must be a positive integer when provided.`,
      );
    }
    if (reviewer.type === "Team" && !hasId) {
      throw new Error(
        `Policy field "environment.reviewers[${i}]" of type "Team" must specify a positive integer "id".`,
      );
    }
  }

  const branchPolicy = env.deploymentBranchPolicy;
  if (!branchPolicy || typeof branchPolicy !== "object" || Array.isArray(branchPolicy)) {
    throw new Error(`Policy field "environment.deploymentBranchPolicy" must be an object.`);
  }
  if (typeof branchPolicy.protectedBranches !== "boolean") {
    throw new Error(
      `Policy field "environment.deploymentBranchPolicy.protectedBranches" must be a boolean.`,
    );
  }
  if (typeof branchPolicy.customBranchPolicies !== "boolean") {
    throw new Error(
      `Policy field "environment.deploymentBranchPolicy.customBranchPolicies" must be a boolean.`,
    );
  }
  if (branchPolicy.protectedBranches && branchPolicy.customBranchPolicies) {
    throw new Error(
      `Policy "environment.deploymentBranchPolicy" cannot enable both protectedBranches and customBranchPolicies.`,
    );
  }
  if (!Array.isArray(branchPolicy.tagPatterns) || branchPolicy.tagPatterns.length === 0) {
    throw new Error(
      `Policy field "environment.deploymentBranchPolicy.tagPatterns" must be a non-empty array.`,
    );
  }
  for (let i = 0; i < branchPolicy.tagPatterns.length; i += 1) {
    assertNonEmptyString(
      branchPolicy.tagPatterns[i],
      `environment.deploymentBranchPolicy.tagPatterns[${i}]`,
    );
  }

  const ruleset = policy.tagRuleset;
  if (!ruleset || typeof ruleset !== "object" || Array.isArray(ruleset)) {
    throw new Error(`Policy field "tagRuleset" must be an object.`);
  }
  assertNonEmptyString(ruleset.name, "tagRuleset.name");
  if (ruleset.target !== "tag") {
    throw new Error(`Policy field "tagRuleset.target" must be "tag".`);
  }
  if (!["active", "evaluate", "disabled"].includes(ruleset.enforcement)) {
    throw new Error(
      `Policy field "tagRuleset.enforcement" must be "active", "evaluate", or "disabled".`,
    );
  }
  if (!Array.isArray(ruleset.include) || ruleset.include.length === 0) {
    throw new Error(`Policy field "tagRuleset.include" must be a non-empty array.`);
  }
  for (let i = 0; i < ruleset.include.length; i += 1) {
    assertNonEmptyString(ruleset.include[i], `tagRuleset.include[${i}]`);
  }
  if (!Array.isArray(ruleset.exclude)) {
    throw new Error(`Policy field "tagRuleset.exclude" must be an array.`);
  }
  for (let i = 0; i < ruleset.exclude.length; i += 1) {
    assertNonEmptyString(ruleset.exclude[i], `tagRuleset.exclude[${i}]`);
  }
  if (!Array.isArray(ruleset.rules) || ruleset.rules.length === 0) {
    throw new Error(`Policy field "tagRuleset.rules" must be a non-empty array.`);
  }
  for (let i = 0; i < ruleset.rules.length; i += 1) {
    assertNonEmptyString(ruleset.rules[i], `tagRuleset.rules[${i}]`);
  }
  if (!Array.isArray(ruleset.bypassActors)) {
    throw new Error(`Policy field "tagRuleset.bypassActors" must be an array.`);
  }

  return policy;
}

export function loadPolicy(policyPath = DEFAULT_POLICY_PATH) {
  if (!fs.existsSync(policyPath)) {
    throw new Error(`Release governance policy file not found: ${policyPath}`);
  }
  const raw = fs.readFileSync(policyPath, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${policyPath}: ${err.message}`, { cause: err });
  }
  return validatePolicy(parsed);
}

export function resolveAuthToken(env = process.env) {
  const candidates = [
    ["RELEASE_GOVERNANCE_TOKEN", env.RELEASE_GOVERNANCE_TOKEN],
    ["GH_TOKEN", env.GH_TOKEN],
    ["GITHUB_TOKEN", env.GITHUB_TOKEN],
  ];
  for (const [source, value] of candidates) {
    if (typeof value === "string" && value.trim().length > 0) {
      return { token: value.trim(), source };
    }
  }

  const ghResult = spawnSync("gh", ["auth", "token"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (ghResult.status === 0 && typeof ghResult.stdout === "string" && ghResult.stdout.trim()) {
    return { token: ghResult.stdout.trim(), source: "gh auth token" };
  }

  return null;
}

export function createGitHubClient({
  apiBaseUrl = DEFAULT_API_BASE_URL,
  token,
  fetchImpl = fetch,
}) {
  const base = apiBaseUrl.replace(/\/+$/, "");

  async function request(method, endpoint, { body, allow404 = false } = {}) {
    const url = `${base}${endpoint}`;
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": "turq-wallet-release-governance",
    };
    const init = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const res = await fetchImpl(url, init);
    const text = await res.text();
    let data = null;
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }

    if (res.status === 404 && allow404) {
      return { status: 404, data: null };
    }

    if (!res.ok) {
      const apiMessage =
        data && typeof data === "object" && typeof data.message === "string"
          ? data.message
          : text || res.statusText;
      let hint = "";
      if (res.status === 401) {
        hint = " (check that your token is valid and not expired)";
      } else if (res.status === 403) {
        hint =
          method === "GET"
            ? " (ensure the token has Administration: read permission on this repository)"
            : " (ensure the token has Administration: write permission on this repository)";
      }
      const err = new Error(
        `GitHub API ${method} ${endpoint} failed (${res.status}): ${apiMessage}${hint}`,
      );
      err.status = res.status;
      err.endpoint = endpoint;
      throw err;
    }

    return { status: res.status, data };
  }

  return { request };
}

function splitRepo(repo) {
  const parts = repo.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repository "${repo}". Expected "owner/repo".`);
  }
  return { owner: parts[0], name: parts[1] };
}

function formatReviewerLabel(reviewer) {
  const parts = [reviewer.type];
  if (reviewer.handle) parts.push(`@${reviewer.handle}`);
  if (reviewer.id) parts.push(`id=${reviewer.id}`);
  return parts.join(" ");
}

function extractEnvironmentReviewers(envData) {
  const rules = Array.isArray(envData?.protection_rules) ? envData.protection_rules : [];
  const reviewerRule = rules.find((rule) => rule.type === "required_reviewers");
  const reviewers = Array.isArray(reviewerRule?.reviewers) ? reviewerRule.reviewers : [];
  return {
    reviewerRule,
    reviewers: reviewers.map((entry) => ({
      type: entry.type,
      id: entry.reviewer?.id ?? null,
      handle: entry.reviewer?.login ?? entry.reviewer?.slug ?? null,
    })),
  };
}

function extractWaitTimer(envData) {
  const rules = Array.isArray(envData?.protection_rules) ? envData.protection_rules : [];
  const waitRule = rules.find((rule) => rule.type === "wait_timer");
  return typeof waitRule?.wait_timer === "number" ? waitRule.wait_timer : 0;
}

function normalizeBypassActorKey(actor) {
  return `${actor.actor_type}:${actor.actor_id ?? "null"}:${actor.bypass_mode ?? "always"}`;
}

export async function checkReleaseGovernance({ client, repo, policy }) {
  const { owner, name } = splitRepo(repo);
  const envName = policy.environment.name;
  const encodedEnv = encodeURIComponent(envName);
  const findings = [];

  // 1. Verify release environment
  const envRes = await client.request("GET", `/repos/${owner}/${name}/environments/${encodedEnv}`, {
    allow404: true,
  });

  if (envRes.status === 404 || !envRes.data) {
    findings.push(`Environment "${envName}" does not exist.`);
  } else {
    const envData = envRes.data;
    const expectedWaitTimer = policy.environment.waitTimer ?? 0;
    const actualWaitTimer = extractWaitTimer(envData);
    if (actualWaitTimer !== expectedWaitTimer) {
      findings.push(
        `Environment "${envName}" wait_timer is ${actualWaitTimer} (expected ${expectedWaitTimer}).`,
      );
    }

    const { reviewerRule, reviewers: actualReviewers } = extractEnvironmentReviewers(envData);
    if (!reviewerRule || actualReviewers.length === 0) {
      findings.push(`Environment "${envName}" has no required reviewers configured.`);
    } else {
      const actualPreventSelfReview =
        typeof reviewerRule.prevent_self_review === "boolean"
          ? reviewerRule.prevent_self_review
          : typeof envData.prevent_self_review === "boolean"
            ? envData.prevent_self_review
            : false;

      if (actualPreventSelfReview !== policy.environment.preventSelfReview) {
        findings.push(
          `Environment "${envName}" prevent_self_review is ${actualPreventSelfReview} (expected ${policy.environment.preventSelfReview}).`,
        );
      }

      for (const expected of policy.environment.reviewers) {
        const matched = actualReviewers.some((actual) => {
          if (actual.type !== expected.type) return false;
          if (expected.id !== undefined && expected.id !== null && actual.id !== expected.id) {
            return false;
          }
          if (expected.handle) {
            return (
              typeof actual.handle === "string" &&
              actual.handle.toLowerCase() === expected.handle.toLowerCase()
            );
          }
          return true;
        });
        if (!matched) {
          findings.push(
            `Environment "${envName}" is missing required reviewer ${formatReviewerLabel(expected)}.`,
          );
        }
      }

      for (const actual of actualReviewers) {
        const expectedMatch = policy.environment.reviewers.some((expected) => {
          if (actual.type !== expected.type) return false;
          if (expected.id !== undefined && expected.id !== null && actual.id !== expected.id) {
            return false;
          }
          if (expected.handle) {
            return (
              typeof actual.handle === "string" &&
              actual.handle.toLowerCase() === expected.handle.toLowerCase()
            );
          }
          return true;
        });
        if (!expectedMatch) {
          findings.push(
            `Environment "${envName}" has unexpected reviewer ${formatReviewerLabel(actual)}.`,
          );
        }
      }
    }

    const expectedDbp = policy.environment.deploymentBranchPolicy;
    const actualDbp = envData.deployment_branch_policy;
    if (!actualDbp) {
      findings.push(
        `Environment "${envName}" has no deployment branch/tag policy (expected custom tag policy for ${expectedDbp.tagPatterns.join(", ")}).`,
      );
    } else {
      if (Boolean(actualDbp.protected_branches) !== expectedDbp.protectedBranches) {
        findings.push(
          `Environment "${envName}" deployment_branch_policy.protected_branches is ${Boolean(actualDbp.protected_branches)} (expected ${expectedDbp.protectedBranches}).`,
        );
      }
      if (Boolean(actualDbp.custom_branch_policies) !== expectedDbp.customBranchPolicies) {
        findings.push(
          `Environment "${envName}" deployment_branch_policy.custom_branch_policies is ${Boolean(actualDbp.custom_branch_policies)} (expected ${expectedDbp.customBranchPolicies}).`,
        );
      }
    }

    // 2. Verify custom deployment tag policies
    const policiesRes = await client.request(
      "GET",
      `/repos/${owner}/${name}/environments/${encodedEnv}/deployment-branch-policies`,
    );
    const actualPolicies = Array.isArray(policiesRes.data?.branch_policies)
      ? policiesRes.data.branch_policies
      : [];

    for (const pattern of expectedDbp.tagPatterns) {
      const hasTagPattern = actualPolicies.some(
        (entry) => (entry.type ?? "branch") === "tag" && entry.name === pattern,
      );
      if (!hasTagPattern) {
        findings.push(
          `Environment "${envName}" is missing custom tag deployment policy "${pattern}".`,
        );
      }
    }

    const expectedTagSet = new Set(expectedDbp.tagPatterns);
    for (const entry of actualPolicies) {
      const entryType = entry.type ?? "branch";
      if (entryType !== "tag" || !expectedTagSet.has(entry.name)) {
        findings.push(
          `Environment "${envName}" has unexpected deployment policy (${entryType}: "${entry.name}").`,
        );
      }
    }
  }

  // 3. Verify v* tag ruleset
  const rulesetsRes = await client.request(
    "GET",
    `/repos/${owner}/${name}/rulesets?includes_parents=false`,
  );
  const rulesets = Array.isArray(rulesetsRes.data) ? rulesetsRes.data : [];
  const matchingSummary = rulesets.find(
    (rs) => rs.target === policy.tagRuleset.target && rs.name === policy.tagRuleset.name,
  );

  if (!matchingSummary) {
    findings.push(
      `Tag ruleset "${policy.tagRuleset.name}" does not exist (expected active ruleset for ${policy.tagRuleset.include.join(", ")} with rules: ${policy.tagRuleset.rules.join(", ")}).`,
    );
  } else {
    const detailRes = await client.request(
      "GET",
      `/repos/${owner}/${name}/rulesets/${matchingSummary.id}`,
    );
    const ruleset = detailRes.data;

    if (ruleset.enforcement !== policy.tagRuleset.enforcement) {
      findings.push(
        `Tag ruleset "${policy.tagRuleset.name}" enforcement is "${ruleset.enforcement}" (expected "${policy.tagRuleset.enforcement}").`,
      );
    }

    const actualInclude = Array.isArray(ruleset.conditions?.ref_name?.include)
      ? ruleset.conditions.ref_name.include
      : [];
    for (const pattern of policy.tagRuleset.include) {
      if (!actualInclude.includes(pattern)) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" is missing include pattern "${pattern}".`,
        );
      }
    }

    const actualExclude = Array.isArray(ruleset.conditions?.ref_name?.exclude)
      ? ruleset.conditions.ref_name.exclude
      : [];
    const expectedExcludeSet = new Set(policy.tagRuleset.exclude);
    for (const pattern of policy.tagRuleset.exclude) {
      if (!actualExclude.includes(pattern)) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" is missing exclude pattern "${pattern}".`,
        );
      }
    }
    for (const pattern of actualExclude) {
      if (!expectedExcludeSet.has(pattern)) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" has unexpected exclude pattern "${pattern}".`,
        );
      }
    }

    const actualRules = Array.isArray(ruleset.rules) ? ruleset.rules : [];
    const actualRuleTypes = new Set(actualRules.map((rule) => rule.type));
    for (const ruleType of policy.tagRuleset.rules) {
      if (!actualRuleTypes.has(ruleType)) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" is missing required rule "${ruleType}".`,
        );
      }
    }

    const actualBypass = Array.isArray(ruleset.bypass_actors) ? ruleset.bypass_actors : [];
    const expectedBypassKeys = new Set(policy.tagRuleset.bypassActors.map(normalizeBypassActorKey));
    const actualBypassKeys = new Set(actualBypass.map(normalizeBypassActorKey));
    for (const actor of policy.tagRuleset.bypassActors) {
      if (!actualBypassKeys.has(normalizeBypassActorKey(actor))) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" is missing expected bypass actor ${normalizeBypassActorKey(actor)}.`,
        );
      }
    }
    for (const actor of actualBypass) {
      if (!expectedBypassKeys.has(normalizeBypassActorKey(actor))) {
        findings.push(
          `Tag ruleset "${policy.tagRuleset.name}" has unexpected bypass actor ${normalizeBypassActorKey(actor)}.`,
        );
      }
    }
  }

  return {
    ok: findings.length === 0,
    repo,
    environment: envName,
    ruleset: policy.tagRuleset.name,
    findings,
  };
}

async function resolveReviewerIds({ client, reviewers }) {
  const resolved = [];
  for (const reviewer of reviewers) {
    if (Number.isInteger(reviewer.id) && reviewer.id > 0) {
      resolved.push({ type: reviewer.type, id: reviewer.id, handle: reviewer.handle ?? null });
      continue;
    }

    if (reviewer.type !== "User") {
      throw new Error(
        `Cannot resolve reviewer of type "${reviewer.type}" without an explicit positive integer "id".`,
      );
    }

    const userRes = await client.request("GET", `/users/${encodeURIComponent(reviewer.handle)}`);
    const userId = userRes.data?.id;
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new Error(`Could not resolve GitHub user ID for handle "${reviewer.handle}".`);
    }
    resolved.push({ type: "User", id: userId, handle: reviewer.handle });
  }
  return resolved;
}

export async function applyReleaseGovernance({ client, repo, policy }) {
  const { owner, name } = splitRepo(repo);
  const envName = policy.environment.name;
  const encodedEnv = encodeURIComponent(envName);
  const actions = [];

  // 1. Resolve reviewer IDs and create/update environment
  const resolvedReviewers = await resolveReviewerIds({
    client,
    reviewers: policy.environment.reviewers,
  });

  await client.request("PUT", `/repos/${owner}/${name}/environments/${encodedEnv}`, {
    body: {
      wait_timer: policy.environment.waitTimer ?? 0,
      prevent_self_review: policy.environment.preventSelfReview,
      reviewers: resolvedReviewers.map(({ type, id }) => ({ type, id })),
      deployment_branch_policy: {
        protected_branches: policy.environment.deploymentBranchPolicy.protectedBranches,
        custom_branch_policies: policy.environment.deploymentBranchPolicy.customBranchPolicies,
      },
    },
  });
  actions.push(
    `Configured environment "${envName}" with reviewers [${resolvedReviewers.map(formatReviewerLabel).join(", ")}] and prevent_self_review=${policy.environment.preventSelfReview}.`,
  );

  // 2. Reconcile custom deployment tag policies
  const existingPoliciesRes = await client.request(
    "GET",
    `/repos/${owner}/${name}/environments/${encodedEnv}/deployment-branch-policies`,
  );
  const existingPolicies = Array.isArray(existingPoliciesRes.data?.branch_policies)
    ? existingPoliciesRes.data.branch_policies
    : [];

  const expectedPatterns = new Set(policy.environment.deploymentBranchPolicy.tagPatterns);

  for (const entry of existingPolicies) {
    const entryType = entry.type ?? "branch";
    if (entryType !== "tag" || !expectedPatterns.has(entry.name)) {
      await client.request(
        "DELETE",
        `/repos/${owner}/${name}/environments/${encodedEnv}/deployment-branch-policies/${entry.id}`,
      );
      actions.push(
        `Removed unexpected deployment policy (${entryType}: "${entry.name}") from environment "${envName}".`,
      );
    }
  }

  for (const pattern of policy.environment.deploymentBranchPolicy.tagPatterns) {
    const alreadyExists = existingPolicies.some(
      (entry) => (entry.type ?? "branch") === "tag" && entry.name === pattern,
    );
    if (!alreadyExists) {
      await client.request(
        "POST",
        `/repos/${owner}/${name}/environments/${encodedEnv}/deployment-branch-policies`,
        {
          body: {
            name: pattern,
            type: "tag",
          },
        },
      );
      actions.push(`Added custom tag deployment policy "${pattern}" to environment "${envName}".`);
    }
  }

  // 3. Create or update v* tag ruleset
  const rulesetsRes = await client.request(
    "GET",
    `/repos/${owner}/${name}/rulesets?includes_parents=false`,
  );
  const rulesets = Array.isArray(rulesetsRes.data) ? rulesetsRes.data : [];
  const existingRuleset = rulesets.find(
    (rs) => rs.target === policy.tagRuleset.target && rs.name === policy.tagRuleset.name,
  );

  const rulesetPayload = {
    name: policy.tagRuleset.name,
    target: policy.tagRuleset.target,
    enforcement: policy.tagRuleset.enforcement,
    conditions: {
      ref_name: {
        include: policy.tagRuleset.include,
        exclude: policy.tagRuleset.exclude,
      },
    },
    rules: policy.tagRuleset.rules.map((type) => ({ type })),
    bypass_actors: policy.tagRuleset.bypassActors,
  };

  if (existingRuleset) {
    await client.request("PUT", `/repos/${owner}/${name}/rulesets/${existingRuleset.id}`, {
      body: rulesetPayload,
    });
    actions.push(
      `Updated tag ruleset "${policy.tagRuleset.name}" (id=${existingRuleset.id}) for ${policy.tagRuleset.include.join(", ")}.`,
    );
  } else {
    const createdRes = await client.request("POST", `/repos/${owner}/${name}/rulesets`, {
      body: rulesetPayload,
    });
    const createdId = createdRes.data?.id;
    actions.push(
      `Created tag ruleset "${policy.tagRuleset.name}"${createdId ? ` (id=${createdId})` : ""} for ${policy.tagRuleset.include.join(", ")}.`,
    );
  }

  // 4. Verify live state matches policy after applying
  const verification = await checkReleaseGovernance({ client, repo, policy });
  return {
    ok: verification.ok,
    repo,
    environment: envName,
    ruleset: policy.tagRuleset.name,
    actions,
    findings: verification.findings,
  };
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }

  const policy = loadPolicy(options.policyPath);
  const repo =
    options.repo || process.env.GH_REPO || process.env.GITHUB_REPOSITORY || policy.repository;

  const auth = resolveAuthToken(process.env);
  if (!auth) {
    console.error(
      "ERROR: No GitHub authentication token found. Authenticate with `gh auth login` or set RELEASE_GOVERNANCE_TOKEN (or GH_TOKEN).",
    );
    return 1;
  }

  const client = createGitHubClient({
    apiBaseUrl: options.apiBaseUrl,
    token: auth.token,
  });

  if (options.mode === "check") {
    const result = await checkReleaseGovernance({ client, repo, policy });
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
      console.log(
        `OK: Release governance settings for ${repo} match ${path.relative(REPO_ROOT, options.policyPath) || options.policyPath} (environment="${result.environment}", ruleset="${result.ruleset}").`,
      );
    } else {
      console.error(`ERROR: Release governance drift detected for ${repo}:`);
      for (const finding of result.findings) {
        console.error(`  - ${finding}`);
      }
      console.error(
        `Remediation: run \`pnpm release:governance:apply\` with an authenticated admin \`gh\` session to reconcile GitHub settings.`,
      );
    }
    return result.ok ? 0 : 1;
  }

  const result = await applyReleaseGovernance({ client, repo, policy });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const action of result.actions) {
      console.log(`- ${action}`);
    }
    if (result.ok) {
      console.log(`OK: Applied and verified release governance settings for ${repo}.`);
    } else {
      console.error(`ERROR: Applied changes, but verification still reported drift for ${repo}:`);
      for (const finding of result.findings) {
        console.error(`  - ${finding}`);
      }
    }
  }
  return result.ok ? 0 : 1;
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main()
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((err) => {
      console.error(`ERROR: ${err.message}`);
      process.exitCode = 1;
    });
}
