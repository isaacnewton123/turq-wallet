import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  API_DOCS_PARITY_PATHS,
  extractAgentDemoCliFlags,
  extractRequiredFields,
  extractSep41Methods,
  extractYamlBlock,
  parseEnvFile,
  stripTestModule,
  verifyApiDocsParity,
} from "./verify-api-docs-parity.mjs";

const __dirname = import.meta.dirname;
const REPO_ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(__dirname, "verify-api-docs-parity.mjs");

function globFilenameToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${escaped}$`);
}

function copyParityPath(srcRoot, destRoot, relPath) {
  if (relPath.includes("*")) {
    const dirRel = path.dirname(relPath);
    const filePattern = path.basename(relPath);
    const fileRe = globFilenameToRegExp(filePattern);
    const srcDir = path.join(srcRoot, dirRel);
    const destDir = path.join(destRoot, dirRel);
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.isFile() && fileRe.test(entry.name)) {
        fs.copyFileSync(path.join(srcDir, entry.name), path.join(destDir, entry.name));
      }
    }
    return;
  }

  const src = path.join(srcRoot, relPath);
  const dest = path.join(destRoot, relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
}

function createFixtureRepo(t) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-api-docs-parity-"));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (const relPath of API_DOCS_PARITY_PATHS) {
    copyParityPath(REPO_ROOT, tmpDir, relPath);
  }

  return tmpDir;
}

function mutateFile(repoRoot, relPath, transform) {
  const absPath = path.join(repoRoot, relPath);
  const original = fs.readFileSync(absPath, "utf8");
  const updated = transform(original);
  assert.notEqual(updated, original, `Expected mutation to modify ${relPath}`);
  fs.writeFileSync(absPath, updated, "utf8");
}

describe("verify-api-docs-parity helpers", () => {
  it("stripTestModule removes #[cfg(test)] and everything after it", () => {
    const src = 'fn live() {}\n#[cfg(test)]\nmod tests { AppError::Forbidden("TEST_ONLY"); }\n';
    assert.equal(stripTestModule(src), "fn live() {}\n");
    assert.equal(stripTestModule("fn live_only() {}\n"), "fn live_only() {}\n");
  });

  it("extractYamlBlock extracts an indented YAML block and returns null when missing", () => {
    const yaml = [
      "components:",
      "  schemas:",
      "    Alpha:",
      "      type: object",
      "",
      "      required: [id]",
      "    Beta:",
      "      type: string",
    ].join("\n");

    const alpha = extractYamlBlock(yaml, 4, "Alpha");
    assert.ok(alpha);
    assert.ok(alpha.includes("type: object"));
    assert.ok(alpha.includes("required: [id]"));
    assert.ok(!alpha.includes("Beta:"));
    assert.equal(extractYamlBlock(yaml, 4, "Missing"), null);
  });

  it("extractRequiredFields parses both inline arrays and block lists", () => {
    const inlineBlock = "    required: [id, \"status\", 'created_at']\n";
    assert.deepEqual([...extractRequiredFields(inlineBlock)], ["id", "status", "created_at"]);

    const listBlock = [
      "    required:",
      "      - first_field",
      '      - "second_field"',
      "    properties:",
      "      first_field:",
      "        type: string",
    ].join("\n");
    assert.deepEqual([...extractRequiredFields(listBlock)], ["first_field", "second_field"]);
  });

  it("extractSep41Methods extracts deduplicated Some(...) match arms and ignores None arms", () => {
    const rust = [
      "pub fn sep41_amount_arg_index(method: &str) -> Option<usize> {",
      "    match method {",
      '        "transfer" | "approve" => Some(2),',
      '        "burn" => Some(1),',
      '        "balance" => None,',
      "        _ => None,",
      "    }",
      "}",
    ].join("\n");

    assert.deepEqual(extractSep41Methods(rust, "sep41_amount_arg_index"), [
      "transfer",
      "approve",
      "burn",
    ]);
    assert.equal(extractSep41Methods(rust, "missing_fn"), null);
  });

  it("parseEnvFile parses key=value pairs and ignores comments and blank lines", () => {
    const env = [
      "# comment",
      "",
      "TURQ_MCP_IP_HOURLY_LIMIT=600",
      "  TURQ_EMPTY = ",
      "INVALID_LINE_WITHOUT_EQUALS",
      "WITH_EQUALS=a=b",
    ].join("\n");

    const parsed = parseEnvFile(env);
    assert.equal(parsed.get("TURQ_MCP_IP_HOURLY_LIMIT"), "600");
    assert.equal(parsed.get("TURQ_EMPTY"), "");
    assert.equal(parsed.get("WITH_EQUALS"), "a=b");
    assert.equal(parsed.has("INVALID_LINE_WITHOUT_EQUALS"), false);
  });

  it("extractAgentDemoCliFlags extracts CLI match arms with nested braces and ignores fallback", () => {
    const rust = [
      "impl DemoConfig {",
      "    pub fn from_args_and_env() {",
      "        while let Some(flag) = iter.next() {",
      "            match flag.as_str() {",
      '                "--mcp-url" => {',
      '                    cfg.mcp_url = next_flag_value("--mcp-url", &mut iter)?;',
      "                }",
      '                "--amount-stroops" => {',
      "                    if amt <= 0 {",
      '                        return Err("--not-a-flag".into());',
      "                    }",
      "                }",
      '                "--no-wait" => {',
      "                    cfg.wait_for_approval = false;",
      "                }",
      "                _ => return Err(flag),",
      "            }",
      "        }",
      "    }",
      "}",
    ].join("\n");

    assert.deepEqual(extractAgentDemoCliFlags(rust), [
      "--mcp-url",
      "--amount-stroops",
      "--no-wait",
    ]);
    assert.equal(extractAgentDemoCliFlags("fn other() {}"), null);
  });
});

describe("verify-api-docs-parity", () => {
  it("passes against the live repository", () => {
    const { errors, summary } = verifyApiDocsParity(REPO_ROOT);
    assert.deepEqual(errors, []);
    assert.ok(summary.errorCodesChecked >= 30);
    assert.ok(summary.sep41Methods.includes("transfer"));
    assert.ok(summary.sep41RecipientMethods.includes("transfer"));
    assert.equal(summary.mcpEnvVarsChecked, 5);
    assert.equal(summary.mcpBodyLimitKiB, 256);
    assert.equal(summary.publicRpcEnvVarsChecked, 3);
    assert.equal(summary.publicRpcOperationsChecked, 6);
    assert.deepEqual(summary.agentDemoCliFlags, [
      "--mcp-url",
      "--recipient",
      "--audit-address",
      "--amount-stroops",
      "--poll-timeout-secs",
      "--no-wait",
    ]);
    assert.deepEqual(summary.mcpSymbolsVerified, [
      "EndpointRateLimiter::check_mcp",
      "rmcp::transport::streamable_http_server::StreamableHttpService",
    ]);
    assert.equal(summary.adminAuthEnvVarsChecked, 2);
    assert.equal(summary.adminAuthOperationsChecked, 12);
    assert.match(summary.skillVersion, /^\d+\.\d+\.\d+/);
  });

  it("fails on AppError code drift in live server code while ignoring #[cfg(test)]", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "crates/turq-server/src/routes.rs", (src) => {
      const marker = "#[cfg(test)]";
      const idx = src.indexOf(marker);
      assert.notEqual(idx, -1, "Expected #[cfg(test)] in routes.rs");
      return (
        src.slice(0, idx) +
        '\nfn _parity_test_live() -> AppError { AppError::Forbidden("DRIFT_FORBIDDEN_CODE", "drift".into()) }\n' +
        src.slice(idx) +
        '\nfn _parity_test_only() -> AppError { AppError::Forbidden("IGNORED_TEST_CODE", "ignored".into()) }\n'
      );
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("components.responses.Forbidden") && err.includes("DRIFT_FORBIDDEN_CODE"),
      ),
    );
    assert.ok(!errors.some((err) => err.includes("IGNORED_TEST_CODE")));
  });

  it("fails on SEP-41 method list drift between sep41.rs and MCP docs", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "crates/turq-types/src/sep41.rs", (src) =>
      src.replace('"burn" => Some(1),', '"burn" | "mint_drift" => Some(1),'),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some((err) => err.includes("[docs/mcp-protocol.md]") && err.includes("`mint_drift`")),
    );
  });

  it("fails on TURQ_MCP_* env default drift in .env.example", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, ".env.example", (src) =>
      src.replace("TURQ_MCP_IP_HOURLY_LIMIT=600", "TURQ_MCP_IP_HOURLY_LIMIT=999"),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[.env.example]") &&
          err.includes("TURQ_MCP_IP_HOURLY_LIMIT") &&
          err.includes('"999"'),
      ),
    );
  });

  it("fails on apps/extension/package.json and mintlify/skill.md version drift", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "apps/extension/package.json", (src) =>
      src.replace(/"version":\s*"[^"]+"/, '"version": "9.9.9"'),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(errors.some((err) => err.includes("[mintlify/skill.md]") && err.includes('"9.9.9"')));
  });

  it("fails on public RPC OpenAPI endpoint drift", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const healthBlock = extractYamlBlock(src, 2, "/api/v1/health");
      assert.ok(healthBlock, "Expected /api/v1/health block in openapi.yaml");
      const mutatedBlock = healthBlock.replace(
        '"429":\n          $ref: "#/components/responses/TooManyRequests"',
        '"429":\n          description: Removed ref',
      );
      assert.notEqual(mutatedBlock, healthBlock, "Expected 429 ref replacement in /api/v1/health");
      return src.replace(healthBlock, mutatedBlock);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("getHealth (GET /api/v1/health)") &&
          err.includes("#/components/responses/TooManyRequests"),
      ),
    );
  });

  it("fails on public RPC and health cache env default drift in .env.example", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, ".env.example", (src) =>
      src
        .replace("TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT=300", "TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT=123")
        .replace("TURQ_HEALTH_CACHE_TTL_SECS=5\n", ""),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[.env.example]") &&
          err.includes("TURQ_PUBLIC_RPC_IP_HOURLY_LIMIT") &&
          err.includes('"123"') &&
          err.includes('"300"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[.env.example]") && err.includes("Missing TURQ_HEALTH_CACHE_TTL_SECS=5"),
      ),
    );
  });

  it("fails on admin auth OpenAPI 429 and check_admin_auth drift", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const sponsorBlock = extractYamlBlock(src, 2, "/api/v1/tx/sponsor");
      assert.ok(sponsorBlock, "Expected /api/v1/tx/sponsor block in openapi.yaml");
      const mutatedBlock = sponsorBlock
        .replace(
          '"429":\n          $ref: "#/components/responses/TooManyRequests"',
          '"429":\n          description: Removed admin 429 ref',
        )
        .replace("check_admin_auth", "removed_admin_guard");
      assert.notEqual(
        mutatedBlock,
        sponsorBlock,
        "Expected 429 ref and check_admin_auth replacement in /api/v1/tx/sponsor",
      );
      return src.replace(sponsorBlock, mutatedBlock);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("sponsorTx (POST /api/v1/tx/sponsor)") &&
          err.includes("#/components/responses/TooManyRequests"),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("sponsorTx (POST /api/v1/tx/sponsor)") && err.includes("check_admin_auth"),
      ),
    );
  });

  it("exits 0 on live repo and exit code 1 on a mutated fixture via --repo-root", (t) => {
    const stdout = execFileSync(process.execPath, [SCRIPT_PATH], { encoding: "utf8" });
    assert.match(stdout, /API docs \/ OpenAPI parity check passed/);

    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const healthBlock = extractYamlBlock(src, 2, "/api/v1/health");
      assert.ok(healthBlock, "Expected /api/v1/health block in openapi.yaml");
      const mutatedBlock = healthBlock.replace(
        '"429":\n          $ref: "#/components/responses/TooManyRequests"',
        '"429":\n          description: Drift via CLI',
      );
      return src.replace(healthBlock, mutatedBlock);
    });

    assert.throws(
      () => {
        execFileSync(process.execPath, [SCRIPT_PATH, "--repo-root", fixtureRoot], {
          encoding: "utf8",
          stdio: "pipe",
        });
      },
      (err) =>
        err.status === 1 &&
        String(err.stderr).includes("API docs / OpenAPI parity check FAILED") &&
        String(err.stderr).includes("getHealth (GET /api/v1/health)"),
    );
  });

  it("fails on ScopedTokenSummary.status drift in mintlify/openapi.yaml", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const schemaBlock = extractYamlBlock(src, 4, "ScopedTokenSummary");
      assert.ok(schemaBlock, "Expected ScopedTokenSummary block in openapi.yaml");
      const mutatedBlock = schemaBlock
        .replace("        - status\n", "")
        .replace(
          '        status:\n          $ref: "#/components/schemas/TokenLifecycleStatus"\n',
          "",
        );
      assert.notEqual(mutatedBlock, schemaBlock, "Expected status removal in ScopedTokenSummary");
      return src.replace(schemaBlock, mutatedBlock);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) => err.includes("ScopedTokenSummary") && err.includes('missing property "status"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) => err.includes("ScopedTokenSummary") && err.includes('must require field "status"'),
      ),
    );
  });

  it("fails on TokenLifecycleStatus enum drift in mintlify/openapi.yaml", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const enumBlock = extractYamlBlock(src, 4, "TokenLifecycleStatus");
      assert.ok(enumBlock, "Expected TokenLifecycleStatus block in openapi.yaml");
      const mutatedBlock = enumBlock.replace("        - expired\n", "        - suspended\n");
      assert.notEqual(mutatedBlock, enumBlock, "Expected enum mutation in TokenLifecycleStatus");
      return src.replace(enumBlock, mutatedBlock);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("TokenLifecycleStatus") && err.includes('missing Rust variant "expired"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("TokenLifecycleStatus") && err.includes('unexpected variant "suspended"'),
      ),
    );
  });

  it("fails on ErrorBody.technical_detail omission and nullable drift in mintlify/openapi.yaml", (t) => {
    const fixtureMissing = createFixtureRepo(t);
    mutateFile(fixtureMissing, "mintlify/openapi.yaml", (src) => {
      const errorBodyBlock = extractYamlBlock(src, 4, "ErrorBody");
      assert.ok(errorBodyBlock, "Expected ErrorBody block in openapi.yaml");
      const propBlock = extractYamlBlock(errorBodyBlock, 8, "technical_detail");
      assert.ok(propBlock, "Expected technical_detail property in ErrorBody");
      const mutatedBlock = errorBodyBlock.replace(`\n${propBlock}`, "");
      return src.replace(errorBodyBlock, mutatedBlock);
    });

    const missingResult = verifyApiDocsParity(fixtureMissing);
    assert.ok(
      missingResult.errors.some(
        (err) => err.includes("ErrorBody") && err.includes('missing property "technical_detail"'),
      ),
    );

    const fixtureNullableAndRequired = createFixtureRepo(t);
    mutateFile(fixtureNullableAndRequired, "mintlify/openapi.yaml", (src) => {
      const errorBodyBlock = extractYamlBlock(src, 4, "ErrorBody");
      assert.ok(errorBodyBlock, "Expected ErrorBody block in openapi.yaml");
      const mutatedBlock = errorBodyBlock
        .replace("required: [code, message]", "required: [code, message, technical_detail]")
        .replace(
          "        technical_detail:\n          type: string",
          "        technical_detail:\n          type: string\n          nullable: true",
        );
      assert.notEqual(mutatedBlock, errorBodyBlock, "Expected ErrorBody mutation");
      return src.replace(errorBodyBlock, mutatedBlock);
    });

    const nullableResult = verifyApiDocsParity(fixtureNullableAndRequired);
    assert.ok(
      nullableResult.errors.some(
        (err) =>
          err.includes("ErrorBody") &&
          err.includes('must not require optional field "technical_detail"'),
      ),
    );
    assert.ok(
      nullableResult.errors.some(
        (err) =>
          err.includes("ErrorBody.technical_detail") && err.includes("must not set nullable: true"),
      ),
    );
  });

  it("fails on GET /api/v1/tokens expired and status documentation drift", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/api-reference.mdx", (src) =>
      src.replace(
        "Lists active, expired, and revoked scoped tokens with server-computed `status`",
        "Lists active and revoked scoped tokens",
      ),
    );
    mutateFile(fixtureRoot, "docs/architecture.md", (src) =>
      src.replace(
        "Lists active, expired, and revoked scoped agent tokens with server-computed `status`",
        "Lists active and revoked scoped agent tokens",
      ),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[api-reference.mdx]") &&
          err.includes("GET /api/v1/tokens/{target}") &&
          err.includes("expired"),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[docs/architecture.md]") &&
          err.includes("GET /api/v1/tokens/{c_address}") &&
          err.includes("`status`"),
      ),
    );
  });

  it("fails on DappCategory enum and DappsResponse category ref drift in mintlify/openapi.yaml", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const catBlock = extractYamlBlock(src, 4, "DappCategory");
      assert.ok(catBlock, "Expected DappCategory block in openapi.yaml");
      const mutatedCat = catBlock.replace(
        "enum: [defi, payments, oracles, rwa, agentic]",
        "enum: [defi, payments, oracles, rwa, gaming]",
      );
      assert.notEqual(mutatedCat, catBlock, "Expected DappCategory enum mutation");

      const dappsRespBlock = extractYamlBlock(src, 4, "DappsResponse");
      assert.ok(dappsRespBlock, "Expected DappsResponse block in openapi.yaml");
      const mutatedResp = dappsRespBlock.replace(
        '              category:\n                $ref: "#/components/schemas/DappCategory"',
        "              category:\n                type: string",
      );
      assert.notEqual(mutatedResp, dappsRespBlock, "Expected DappsResponse.category mutation");

      return src.replace(catBlock, mutatedCat).replace(dappsRespBlock, mutatedResp);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) => err.includes("DappCategory") && err.includes('missing Rust variant "agentic"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) => err.includes("DappCategory") && err.includes('unexpected variant "gaming"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("DappsResponse.dapps[].category") &&
          err.includes("#/components/schemas/DappCategory"),
      ),
    );
  });

  it("fails on DappEntry skip_serializing_if nullability drift in mintlify/openapi.yaml", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const dappsRespBlock = extractYamlBlock(src, 4, "DappsResponse");
      assert.ok(dappsRespBlock, "Expected DappsResponse block in openapi.yaml");
      const mutatedResp = dappsRespBlock
        .replace(
          "              technical_details:\n                type: string",
          "              technical_details:\n                type: string\n                nullable: true",
        )
        .replace(
          "              app_url:\n                type: string",
          "              app_url:\n                type: string\n                nullable: true",
        )
        .replace(
          "              contract_id:\n                type: string\n                nullable: true",
          "              contract_id:\n                type: string",
        );
      assert.notEqual(mutatedResp, dappsRespBlock, "Expected DappsResponse nullability mutation");
      return src.replace(dappsRespBlock, mutatedResp);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("DappsResponse.dapps[].technical_details") &&
          err.includes("must not set nullable: true"),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("DappsResponse.dapps[].app_url") &&
          err.includes("must not set nullable: true"),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("DappsResponse.dapps[].contract_id") &&
          err.includes("must set nullable: true"),
      ),
    );
  });

  it("fails on missing 403/409 responses for deployAccount and 403 for fundAccount", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const deployBlock = extractYamlBlock(src, 2, "/api/v1/accounts/deploy");
      assert.ok(deployBlock, "Expected /api/v1/accounts/deploy block in openapi.yaml");
      const mutatedDeploy = deployBlock
        .replace('        "403":\n          $ref: "#/components/responses/Forbidden"\n', "")
        .replace('        "409":\n          $ref: "#/components/responses/Conflict"\n', "");
      assert.notEqual(mutatedDeploy, deployBlock, "Expected deployAccount 403/409 removal");

      const fundBlock = extractYamlBlock(src, 2, "/api/v1/accounts/{c_address}/fund");
      assert.ok(fundBlock, "Expected /api/v1/accounts/{c_address}/fund block in openapi.yaml");
      const mutatedFund = fundBlock.replace(
        '        "403":\n          $ref: "#/components/responses/Forbidden"\n',
        "",
      );
      assert.notEqual(mutatedFund, fundBlock, "Expected fundAccount 403 removal");

      return src.replace(deployBlock, mutatedDeploy).replace(fundBlock, mutatedFund);
    });

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) => err.includes("deployAccount") && err.includes("#/components/responses/Forbidden"),
      ),
    );
    assert.ok(
      errors.some(
        (err) => err.includes("deployAccount") && err.includes("#/components/responses/Conflict"),
      ),
    );
    assert.ok(
      errors.some(
        (err) => err.includes("fundAccount") && err.includes("#/components/responses/Forbidden"),
      ),
    );
  });

  it("fails on missing tx/prepare and pairing/start rate-limit docs across OpenAPI and markdown", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "mintlify/openapi.yaml", (src) => {
      const pairingBlock = extractYamlBlock(src, 2, "/api/v1/pairing/start");
      assert.ok(pairingBlock, "Expected /api/v1/pairing/start block in openapi.yaml");
      const mutatedPairing = pairingBlock.replace(
        " Rate-limited to `30/h` per IP and `300/h` global (returns `429` with `Retry-After`).",
        "",
      );
      assert.notEqual(mutatedPairing, pairingBlock, "Expected startPairing rate-limit removal");
      return src.replace(pairingBlock, mutatedPairing);
    });
    mutateFile(fixtureRoot, "docs/architecture.md", (src) =>
      src
        .replace(
          "| `POST /api/v1/tx/prepare`                     | Public (rate-limited: `60/h` per IP, `300/h` global)",
          "| `POST /api/v1/tx/prepare`                     | Public (stateless)",
        )
        .replace(
          "| `POST /api/v1/pairing/start`                  | Public (rate-limited: `30/h` per IP, `300/h` global)",
          "| `POST /api/v1/pairing/start`                  | Public (rate-limited)",
        ),
    );
    mutateFile(fixtureRoot, "mintlify/api-reference.mdx", (src) =>
      src.replace(
        "| `POST /api/v1/pairing/start` | Public (rate-limited: `30/h` per IP, `300/h` global) |",
        "| `POST /api/v1/pairing/start` | Public (rate-limited) |",
      ),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("startPairing (POST /api/v1/pairing/start)") && err.includes('"30/h"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[docs/architecture.md]") &&
          err.includes("POST /api/v1/tx/prepare") &&
          err.includes("Public (stateless)"),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[docs/architecture.md]") &&
          err.includes("POST /api/v1/pairing/start") &&
          err.includes('"30/h"'),
      ),
    );
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[mintlify/api-reference.mdx]") &&
          err.includes("POST /api/v1/pairing/start") &&
          err.includes('"30/h"'),
      ),
    );
  });

  it("fails when a live turq-agent-demo CLI flag is missing from docs", (t) => {
    const fixtureMissingDocFlag = createFixtureRepo(t);
    mutateFile(fixtureMissingDocFlag, "README.md", (src) => src.replaceAll("--no-wait", "--skip"));
    mutateFile(fixtureMissingDocFlag, "AGENTS.md", (src) =>
      src.replaceAll("--poll-timeout-secs", "--timeout"),
    );
    mutateFile(fixtureMissingDocFlag, "docs/mcp-protocol.md", (src) =>
      src.replaceAll("--audit-address", "--audit"),
    );
    mutateFile(fixtureMissingDocFlag, "mintlify/agent-mcp-setup.mdx", (src) =>
      src.replaceAll("--amount-stroops", "--amount"),
    );

    const missingResult = verifyApiDocsParity(fixtureMissingDocFlag);
    assert.ok(
      missingResult.errors.some(
        (err) =>
          err.includes("[README.md]") &&
          err.includes('Missing live turq-agent-demo CLI flag "--no-wait"'),
      ),
    );
    assert.ok(
      missingResult.errors.some(
        (err) =>
          err.includes("[AGENTS.md]") &&
          err.includes('Missing live turq-agent-demo CLI flag "--poll-timeout-secs"'),
      ),
    );
    assert.ok(
      missingResult.errors.some(
        (err) =>
          err.includes("[docs/mcp-protocol.md]") &&
          err.includes('Missing live turq-agent-demo CLI flag "--audit-address"'),
      ),
    );
    assert.ok(
      missingResult.errors.some(
        (err) =>
          err.includes("[mintlify/agent-mcp-setup.mdx]") &&
          err.includes('Missing live turq-agent-demo CLI flag "--amount-stroops"'),
      ),
    );

    const fixtureNewRustFlag = createFixtureRepo(t);
    mutateFile(fixtureNewRustFlag, "crates/turq-agent-demo/src/lib.rs", (src) =>
      src.replace(
        '"--no-wait" => {\n                    cfg.wait_for_approval = false;\n                }',
        '"--no-wait" => {\n                    cfg.wait_for_approval = false;\n                }\n                "--json" => {\n                    cfg.wait_for_approval = false;\n                }',
      ),
    );

    const newFlagResult = verifyApiDocsParity(fixtureNewRustFlag);
    for (const relPath of [
      "README.md",
      "AGENTS.md",
      "docs/mcp-protocol.md",
      "mintlify/agent-mcp-setup.mdx",
    ]) {
      assert.ok(
        newFlagResult.errors.some(
          (err) =>
            err.includes(`[${relPath}]`) &&
            err.includes('Missing live turq-agent-demo CLI flag "--json"'),
        ),
        `Expected missing --json flag error for ${relPath}`,
      );
    }
  });

  it("fails on stale RateLimiter::check_mcp references in MCP and security docs", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    for (const relPath of [
      "docs/architecture.md",
      "docs/mcp-protocol.md",
      "docs/security-and-testing.md",
    ]) {
      mutateFile(fixtureRoot, relPath, (src) =>
        src.replace("EndpointRateLimiter::check_mcp", "RateLimiter::check_mcp"),
      );
    }

    const { errors } = verifyApiDocsParity(fixtureRoot);
    for (const relPath of [
      "docs/architecture.md",
      "docs/mcp-protocol.md",
      "docs/security-and-testing.md",
    ]) {
      assert.ok(
        errors.some(
          (err) =>
            err.includes(`[${relPath}]`) &&
            err.includes('Contains stale symbol "RateLimiter::check_mcp"'),
        ),
        `Expected stale RateLimiter::check_mcp error for ${relPath}`,
      );
    }
  });

  it("fails on stale ::tower::StreamableHttpService reference in docs/architecture.md", (t) => {
    const fixtureRoot = createFixtureRepo(t);
    mutateFile(fixtureRoot, "docs/architecture.md", (src) =>
      src.replace(
        "rmcp::transport::streamable_http_server::StreamableHttpService",
        "rmcp::transport::streamable_http_server::tower::StreamableHttpService",
      ),
    );

    const { errors } = verifyApiDocsParity(fixtureRoot);
    assert.ok(
      errors.some(
        (err) =>
          err.includes("[docs/architecture.md]") &&
          err.includes(
            'Contains stale path "streamable_http_server::tower::StreamableHttpService"',
          ),
      ),
    );
  });
});
