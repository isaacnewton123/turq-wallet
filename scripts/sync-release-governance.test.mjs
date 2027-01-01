import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { describe, it } from "node:test";

import {
  applyReleaseGovernance,
  checkReleaseGovernance,
  createGitHubClient,
  loadPolicy,
  parseArgs,
  validatePolicy,
} from "./sync-release-governance.mjs";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");
const POLICY_PATH = path.join(REPO_ROOT, ".github", "release-governance.json");

function createMockGitHubServer(initialState = {}) {
  const state = {
    users: {
      isaacnewton123: { id: 1001, login: "isaacnewton123" },
      ...(initialState.users ?? {}),
    },
    environments: structuredClone(initialState.environments ?? {}),
    deploymentPolicies: structuredClone(initialState.deploymentPolicies ?? {}),
    rulesets: structuredClone(initialState.rulesets ?? []),
    nextPolicyId: 500,
    nextRulesetId: 900,
    requests: [],
  };

  function sendJson(res, status, payload) {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(payload === null ? "" : JSON.stringify(payload));
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const body = rawBody.length > 0 ? JSON.parse(rawBody) : null;

    state.requests.push({
      method: req.method,
      pathname: url.pathname,
      search: url.search,
      body,
      auth: req.headers.authorization,
    });

    if (req.headers.authorization !== "Bearer test-token") {
      return sendJson(res, 401, { message: "Bad credentials" });
    }

    // GET /users/:handle
    const userMatch = url.pathname.match(/^\/users\/([^/]+)$/);
    if (req.method === "GET" && userMatch) {
      const handle = decodeURIComponent(userMatch[1]);
      const user = state.users[handle];
      if (!user) {
        return sendJson(res, 404, { message: "Not Found" });
      }
      return sendJson(res, 200, user);
    }

    // GET/PUT /repos/:owner/:repo/environments/:env
    const envMatch = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/environments\/([^/]+)$/);
    if (envMatch) {
      const envName = decodeURIComponent(envMatch[1]);
      if (req.method === "GET") {
        const env = state.environments[envName];
        if (!env) {
          return sendJson(res, 404, { message: "Not Found" });
        }
        return sendJson(res, 200, env);
      }
      if (req.method === "PUT") {
        const protectionRules = [];
        if (typeof body.wait_timer === "number" && body.wait_timer > 0) {
          protectionRules.push({
            id: 1,
            type: "wait_timer",
            wait_timer: body.wait_timer,
          });
        }
        if (Array.isArray(body.reviewers) && body.reviewers.length > 0) {
          protectionRules.push({
            id: 2,
            type: "required_reviewers",
            prevent_self_review: Boolean(body.prevent_self_review),
            reviewers: body.reviewers.map((entry) => {
              const user = Object.values(state.users).find((u) => u.id === entry.id);
              return {
                type: entry.type,
                reviewer: {
                  id: entry.id,
                  login: user?.login ?? `user-${entry.id}`,
                },
              };
            }),
          });
        }
        state.environments[envName] = {
          name: envName,
          can_admins_bypass:
            typeof body.can_admins_bypass === "boolean" ? body.can_admins_bypass : true,
          protection_rules: protectionRules,
          deployment_branch_policy: body.deployment_branch_policy ?? null,
        };
        if (!state.deploymentPolicies[envName]) {
          state.deploymentPolicies[envName] = [];
        }
        return sendJson(res, 200, state.environments[envName]);
      }
    }

    // GET/POST /repos/:owner/:repo/environments/:env/deployment-branch-policies
    const policiesMatch = url.pathname.match(
      /^\/repos\/[^/]+\/[^/]+\/environments\/([^/]+)\/deployment-branch-policies$/,
    );
    if (policiesMatch) {
      const envName = decodeURIComponent(policiesMatch[1]);
      if (!state.environments[envName]) {
        return sendJson(res, 404, { message: "Not Found" });
      }
      if (req.method === "GET") {
        const list = state.deploymentPolicies[envName] ?? [];
        return sendJson(res, 200, { total_count: list.length, branch_policies: list });
      }
      if (req.method === "POST") {
        const created = {
          id: state.nextPolicyId++,
          name: body.name,
          type: body.type ?? "branch",
        };
        state.deploymentPolicies[envName] = [...(state.deploymentPolicies[envName] ?? []), created];
        return sendJson(res, 200, created);
      }
    }

    // DELETE /repos/:owner/:repo/environments/:env/deployment-branch-policies/:id
    const policyDeleteMatch = url.pathname.match(
      /^\/repos\/[^/]+\/[^/]+\/environments\/([^/]+)\/deployment-branch-policies\/(\d+)$/,
    );
    if (req.method === "DELETE" && policyDeleteMatch) {
      const envName = decodeURIComponent(policyDeleteMatch[1]);
      const policyId = Number(policyDeleteMatch[2]);
      state.deploymentPolicies[envName] = (state.deploymentPolicies[envName] ?? []).filter(
        (entry) => entry.id !== policyId,
      );
      return sendJson(res, 204, null);
    }

    // GET/POST /repos/:owner/:repo/rulesets
    const rulesetsMatch = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/rulesets$/);
    if (rulesetsMatch) {
      if (req.method === "GET") {
        const summaries = state.rulesets.map(({ id, name, target, enforcement }) => ({
          id,
          name,
          target,
          enforcement,
        }));
        return sendJson(res, 200, summaries);
      }
      if (req.method === "POST") {
        const created = {
          id: state.nextRulesetId++,
          ...body,
        };
        state.rulesets.push(created);
        return sendJson(res, 201, created);
      }
    }

    // GET/PUT /repos/:owner/:repo/rulesets/:id
    const rulesetDetailMatch = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/rulesets\/(\d+)$/);
    if (rulesetDetailMatch) {
      const rulesetId = Number(rulesetDetailMatch[1]);
      const index = state.rulesets.findIndex((rs) => rs.id === rulesetId);
      if (index === -1) {
        return sendJson(res, 404, { message: "Not Found" });
      }
      if (req.method === "GET") {
        return sendJson(res, 200, state.rulesets[index]);
      }
      if (req.method === "PUT") {
        state.rulesets[index] = {
          id: rulesetId,
          ...body,
        };
        return sendJson(res, 200, state.rulesets[index]);
      }
    }

    return sendJson(res, 404, { message: `Unhandled ${req.method} ${url.pathname}` });
  });

  return {
    state,
    async listen() {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address();
      return `http://127.0.0.1:${port}`;
    },
    async close() {
      await new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}

describe("release governance policy and CLI parsing", () => {
  it("loads and validates .github/release-governance.json", () => {
    const policy = loadPolicy(POLICY_PATH);
    assert.equal(policy.repository, "isaacnewton123/turq-wallet");
    assert.equal(policy.environment.name, "release");
    assert.equal(policy.environment.preventSelfReview, false);
    assert.equal(policy.environment.canAdminsBypass, false);
    assert.deepEqual(policy.environment.deploymentBranchPolicy.tagPatterns, ["v*"]);
    assert.deepEqual(policy.tagRuleset.include, ["refs/tags/v*"]);
    assert.deepEqual(policy.tagRuleset.rules, ["deletion", "non_fast_forward"]);
    assert.equal(policy.branchRuleset.name, "Protect main branch");
    assert.equal(policy.branchRuleset.target, "branch");
    assert.equal(policy.branchRuleset.enforcement, "active");
    assert.deepEqual(policy.branchRuleset.include, ["~DEFAULT_BRANCH"]);
    assert.deepEqual(
      policy.branchRuleset.rules.map((rule) => (typeof rule === "string" ? rule : rule.type)),
      ["deletion", "non_fast_forward", "pull_request", "required_status_checks"],
    );
    const statusChecksRule = policy.branchRuleset.rules.find(
      (rule) => typeof rule === "object" && rule.type === "required_status_checks",
    );
    assert.equal(statusChecksRule.parameters.strict_required_status_checks_policy, true);
    assert.deepEqual(statusChecksRule.parameters.required_status_checks, [
      { context: "CI Status", integration_id: 15368 },
    ]);
  });

  it("validates branchRuleset schema including parameterized and parameterless rules", () => {
    const base = loadPolicy(POLICY_PATH);

    const missingBranch = structuredClone(base);
    delete missingBranch.branchRuleset;
    assert.throws(() => validatePolicy(missingBranch), /"branchRuleset" must be an object/);

    const wrongTarget = structuredClone(base);
    wrongTarget.branchRuleset.target = "tag";
    assert.throws(() => validatePolicy(wrongTarget), /"branchRuleset\.target" must be "branch"/);

    const badParams = structuredClone(base);
    badParams.branchRuleset.rules.push({ type: "linear_history", parameters: ["invalid"] });
    assert.throws(
      () => validatePolicy(badParams),
      /branchRuleset\.rules\[\d+\]\.parameters" must be an object/,
    );

    const emptyChecks = structuredClone(base);
    const checksRule = emptyChecks.branchRuleset.rules.find(
      (rule) => typeof rule === "object" && rule.type === "required_status_checks",
    );
    checksRule.parameters.required_status_checks = [];
    assert.throws(
      () => validatePolicy(emptyChecks),
      /required_status_checks" must be a non-empty array/,
    );

    const duplicateRule = structuredClone(base);
    duplicateRule.branchRuleset.rules.push({ type: "deletion" });
    assert.throws(() => validatePolicy(duplicateRule), /contains duplicate rule "deletion"/);
  });

  it("supports explicit reviewer user IDs in policy validation", () => {
    const policy = loadPolicy(POLICY_PATH);
    const withExplicitId = structuredClone(policy);
    withExplicitId.environment.reviewers = [{ type: "User", handle: "isaacnewton123", id: 1001 }];
    assert.doesNotThrow(() => validatePolicy(withExplicitId));
  });

  it("rejects missing or non-boolean environment.canAdminsBypass in policy validation", () => {
    const base = loadPolicy(POLICY_PATH);

    const missing = structuredClone(base);
    delete missing.environment.canAdminsBypass;
    assert.throws(
      () => validatePolicy(missing),
      /Policy field "environment\.canAdminsBypass" must be a boolean\./,
    );

    for (const invalidValue of ["false", null, 0, {}]) {
      const invalid = structuredClone(base);
      invalid.environment.canAdminsBypass = invalidValue;
      assert.throws(
        () => validatePolicy(invalid),
        /Policy field "environment\.canAdminsBypass" must be a boolean\./,
      );
    }
  });

  it("rejects conflicting or missing mode flags", () => {
    assert.throws(() => parseArgs([]), /Specify either --check or --apply/);
    assert.throws(() => parseArgs(["--check", "--apply"]), /Cannot specify both/);
    assert.equal(parseArgs(["--check"]).mode, "check");
    assert.equal(parseArgs(["--apply"]).mode, "apply");
  });
});

describe("sync-release-governance against mock GitHub API", () => {
  it("detects missing environment and missing ruleset, then applies idempotently", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const mock = createMockGitHubServer();
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });

      const initialCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(initialCheck.ok, false);
      assert.ok(
        initialCheck.findings.some((f) => f.includes('Environment "release" does not exist')),
      );
      assert.ok(
        initialCheck.findings.some((f) =>
          f.includes('Tag ruleset "Protect release tags (v*)" does not exist'),
        ),
      );
      assert.ok(
        initialCheck.findings.some((f) =>
          f.includes('Branch ruleset "Protect main branch" does not exist'),
        ),
      );

      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);
      assert.deepEqual(applied.findings, []);

      const postCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(postCheck.ok, true);
      assert.deepEqual(postCheck.findings, []);

      // Re-running apply is idempotent and keeps exactly two rulesets (tag + branch) and one tag policy
      const reapplied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(reapplied.ok, true);
      assert.equal(mock.state.rulesets.length, 2);
      assert.ok(
        mock.state.rulesets.some(
          (rs) => rs.target === "tag" && rs.name === "Protect release tags (v*)",
        ),
      );
      assert.ok(
        mock.state.rulesets.some(
          (rs) => rs.target === "branch" && rs.name === "Protect main branch",
        ),
      );
      assert.equal(mock.state.deploymentPolicies.release.length, 1);
      assert.deepEqual(mock.state.deploymentPolicies.release[0].name, "v*");
      assert.deepEqual(mock.state.deploymentPolicies.release[0].type, "tag");
    } finally {
      await mock.close();
    }
  });

  it("detects and remediates drifted deployment policies, missing rules, and unexpected bypass actors", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const mock = createMockGitHubServer({
      environments: {
        release: {
          name: "release",
          protection_rules: [],
          deployment_branch_policy: {
            protected_branches: false,
            custom_branch_policies: true,
          },
        },
      },
      deploymentPolicies: {
        release: [{ id: 42, name: "main", type: "branch" }],
      },
      rulesets: [
        {
          id: 77,
          name: "Protect release tags (v*)",
          target: "tag",
          enforcement: "disabled",
          conditions: {
            ref_name: {
              include: ["refs/tags/v*"],
              exclude: ["refs/tags/v0.*"],
            },
          },
          rules: [{ type: "deletion" }],
          bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
        },
      ],
    });
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });

      const driftCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(driftCheck.ok, false);
      assert.ok(driftCheck.findings.some((f) => f.includes("no required reviewers")));
      assert.ok(
        driftCheck.findings.some((f) => f.includes('missing custom tag deployment policy "v*"')),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes('unexpected deployment policy (branch: "main")'),
        ),
      );
      assert.ok(driftCheck.findings.some((f) => f.includes('enforcement is "disabled"')));
      assert.ok(
        driftCheck.findings.some((f) => f.includes('unexpected exclude pattern "refs/tags/v0.*"')),
      );
      assert.ok(
        driftCheck.findings.some((f) => f.includes('missing required rule "non_fast_forward"')),
      );
      assert.ok(driftCheck.findings.some((f) => f.includes("unexpected bypass actor")));

      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);
      assert.deepEqual(applied.findings, []);
      assert.equal(mock.state.rulesets.length, 2);
      const tagRuleset = mock.state.rulesets.find((rs) => rs.target === "tag");
      assert.equal(tagRuleset.id, 77);
      assert.equal(tagRuleset.enforcement, "active");
      const branchRuleset = mock.state.rulesets.find((rs) => rs.target === "branch");
      assert.equal(branchRuleset.name, "Protect main branch");
      assert.equal(branchRuleset.enforcement, "active");
      assert.equal(mock.state.deploymentPolicies.release.length, 1);
      assert.equal(mock.state.deploymentPolicies.release[0].name, "v*");
      assert.equal(mock.state.deploymentPolicies.release[0].type, "tag");
    } finally {
      await mock.close();
    }
  });

  it("detects and remediates branchRuleset drift including missing CI Status and drifted parameters", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const mock = createMockGitHubServer({
      rulesets: [
        {
          id: 88,
          name: "Protect main branch",
          target: "branch",
          enforcement: "evaluate",
          conditions: {
            ref_name: {
              include: ["refs/heads/develop"],
              exclude: ["refs/heads/main"],
            },
          },
          rules: [
            { type: "deletion" },
            {
              type: "pull_request",
              parameters: {
                required_approving_review_count: 2,
                dismiss_stale_reviews_on_push: false,
                require_code_owner_review: false,
                require_last_push_approval: false,
                required_review_thread_resolution: false,
              },
            },
            {
              type: "required_status_checks",
              parameters: {
                strict_required_status_checks_policy: false,
                do_not_enforce_on_create: false,
                required_status_checks: [{ context: "Some Other Check", integration_id: null }],
              },
            },
          ],
          bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
        },
      ],
    });
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });

      const driftCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(driftCheck.ok, false);
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes('Branch ruleset "Protect main branch" enforcement is "evaluate"'),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'Branch ruleset "Protect main branch" is missing include pattern "~DEFAULT_BRANCH"',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'Branch ruleset "Protect main branch" has unexpected include pattern "refs/heads/develop"',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'Branch ruleset "Protect main branch" has unexpected exclude pattern "refs/heads/main"',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'Branch ruleset "Protect main branch" is missing required rule "non_fast_forward"',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes('rule "required_status_checks" is missing required status check "CI Status"'),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'rule "required_status_checks" parameter "strict_required_status_checks_policy" is false (expected true)',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes(
            'rule "pull_request" parameter "required_approving_review_count" is 2 (expected 0)',
          ),
        ),
      );
      assert.ok(
        driftCheck.findings.some((f) =>
          f.includes('Branch ruleset "Protect main branch" has unexpected bypass actor'),
        ),
      );

      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);
      assert.deepEqual(applied.findings, []);

      // Simulate extra server-default fields returned by GitHub API (e.g. allowed_merge_methods)
      const branchRuleset = mock.state.rulesets.find((rs) => rs.id === 88);
      assert.ok(branchRuleset);
      const prRule = branchRuleset.rules.find((r) => r.type === "pull_request");
      prRule.parameters.allowed_merge_methods = ["merge", "squash", "rebase"];
      const checksRule = branchRuleset.rules.find((r) => r.type === "required_status_checks");
      assert.equal(checksRule.parameters.strict_required_status_checks_policy, true);
      assert.deepEqual(checksRule.parameters.required_status_checks, [
        { context: "CI Status", integration_id: 15368 },
      ]);

      const postCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(postCheck.ok, true);
      assert.deepEqual(postCheck.findings, []);
    } finally {
      await mock.close();
    }
  });

  it("detects drift when strict_required_status_checks_policy is false or CI Status integration_id is null or mismatched", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const mock = createMockGitHubServer();
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });

      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);

      const branchRuleset = mock.state.rulesets.find(
        (rs) => rs.target === "branch" && rs.name === "Protect main branch",
      );
      assert.ok(branchRuleset);
      const checksRule = branchRuleset.rules.find((r) => r.type === "required_status_checks");
      assert.ok(checksRule);

      // 1. Drift when strict_required_status_checks_policy is false
      checksRule.parameters.strict_required_status_checks_policy = false;
      const nonStrictCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(nonStrictCheck.ok, false);
      assert.ok(
        nonStrictCheck.findings.some((f) =>
          f.includes(
            'rule "required_status_checks" parameter "strict_required_status_checks_policy" is false (expected true)',
          ),
        ),
      );

      // 2. Drift when CI Status has integration_id: null (unpinned)
      checksRule.parameters.strict_required_status_checks_policy = true;
      checksRule.parameters.required_status_checks = [
        { context: "CI Status", integration_id: null },
      ];
      const nullIntegrationCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(nullIntegrationCheck.ok, false);
      assert.ok(
        nullIntegrationCheck.findings.some((f) =>
          f.includes('rule "required_status_checks" is missing required status check "CI Status"'),
        ),
      );

      // 3. Drift when CI Status has a mismatched integration_id
      checksRule.parameters.required_status_checks = [
        { context: "CI Status", integration_id: 99999 },
      ];
      const wrongIntegrationCheck = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(wrongIntegrationCheck.ok, false);
      assert.ok(
        wrongIntegrationCheck.findings.some((f) =>
          f.includes('rule "required_status_checks" is missing required status check "CI Status"'),
        ),
      );

      // 4. Re-applying remediates the drifted status check settings
      const remediated = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(remediated.ok, true);
      assert.deepEqual(remediated.findings, []);
    } finally {
      await mock.close();
    }
  });

  it("preserves unrelated environments (e.g. staging - mintlify) and unrelated rulesets during apply", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const unrelatedEnv = {
      name: "staging - mintlify",
      protection_rules: [],
      deployment_branch_policy: null,
    };
    const unrelatedRuleset = {
      id: 55,
      name: "Custom docs ruleset",
      target: "branch",
      enforcement: "active",
      conditions: {
        ref_name: {
          include: ["refs/heads/docs/*"],
          exclude: [],
        },
      },
      rules: [{ type: "deletion" }],
      bypass_actors: [],
    };
    const mock = createMockGitHubServer({
      environments: {
        "staging - mintlify": unrelatedEnv,
      },
      rulesets: [unrelatedRuleset],
    });
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });
      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);
      assert.deepEqual(mock.state.environments["staging - mintlify"], unrelatedEnv);
      assert.equal(mock.state.rulesets.length, 3);
      assert.deepEqual(
        mock.state.rulesets.find((rs) => rs.id === 55),
        unrelatedRuleset,
      );
    } finally {
      await mock.close();
    }
  });

  it("uses explicit reviewer user IDs without calling /users/:handle", async () => {
    const policy = structuredClone(loadPolicy(POLICY_PATH));
    policy.environment.reviewers = [{ type: "User", handle: "isaacnewton123", id: 1001 }];

    const mock = createMockGitHubServer();
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });
      const applied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(applied.ok, true);
      assert.equal(
        mock.state.requests.some((req) => req.pathname.startsWith("/users/")),
        false,
      );
    } finally {
      await mock.close();
    }
  });

  it("detects can_admins_bypass drift (true or omitted) and reconciles idempotently to false", async () => {
    const policy = loadPolicy(POLICY_PATH);
    const mock = createMockGitHubServer();
    const apiBaseUrl = await mock.listen();

    try {
      const client = createGitHubClient({ apiBaseUrl, token: "test-token" });

      // Seed a fully compliant baseline via apply, then drift only can_admins_bypass
      const baseline = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(baseline.ok, true);
      assert.equal(mock.state.environments.release.can_admins_bypass, false);
      assert.ok(baseline.actions.some((action) => action.includes("can_admins_bypass=false")));

      // 1. Explicit drift: can_admins_bypass set to true
      mock.state.environments.release.can_admins_bypass = true;
      const explicitDrift = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(explicitDrift.ok, false);
      assert.deepEqual(explicitDrift.findings, [
        'Environment "release" can_admins_bypass is true (expected false).',
      ]);

      // 2. Omitted field: GitHub defaults can_admins_bypass to true when absent
      delete mock.state.environments.release.can_admins_bypass;
      const omittedDrift = await checkReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(omittedDrift.ok, false);
      assert.deepEqual(omittedDrift.findings, [
        'Environment "release" can_admins_bypass is true (expected false).',
      ]);

      // 3. Mock PUT without can_admins_bypass defaults to true
      await client.request("PUT", `/repos/${policy.repository}/environments/release`, {
        body: {
          wait_timer: 0,
          prevent_self_review: false,
          reviewers: [{ type: "User", id: 1001 }],
          deployment_branch_policy: {
            protected_branches: false,
            custom_branch_policies: true,
          },
        },
      });
      assert.equal(mock.state.environments.release.can_admins_bypass, true);

      // 4. Reconcile back to false and verify idempotency
      const reconciled = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(reconciled.ok, true);
      assert.deepEqual(reconciled.findings, []);
      assert.equal(mock.state.environments.release.can_admins_bypass, false);

      const envPutRequests = mock.state.requests.filter(
        (req) =>
          req.method === "PUT" &&
          req.pathname === `/repos/${policy.repository}/environments/release`,
      );
      assert.equal(envPutRequests.at(-1).body.can_admins_bypass, false);

      const reapplied = await applyReleaseGovernance({
        client,
        repo: policy.repository,
        policy,
      });
      assert.equal(reapplied.ok, true);
      assert.deepEqual(reapplied.findings, []);
      assert.equal(mock.state.environments.release.can_admins_bypass, false);
    } finally {
      await mock.close();
    }
  });
});
