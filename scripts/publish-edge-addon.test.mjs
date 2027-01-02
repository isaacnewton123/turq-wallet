import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { extractOperationId, publishEdgeAddon, redactSecrets } from "./publish-edge-addon.mjs";

const tempDirs = [];

function createTempZip(contents = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turq-edge-publish-"));
  tempDirs.push(dir);
  const zipPath = path.join(dir, "turq-wallet-0.1.6-edge.zip");
  fs.writeFileSync(zipPath, contents);
  return { dir, zipPath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("extractOperationId", () => {
  it("extracts bare GUIDs, relative paths, and full HTTPS URLs", () => {
    assert.equal(
      extractOperationId("12345678-1234-4234-8234-1234567890ab"),
      "12345678-1234-4234-8234-1234567890ab",
    );
    assert.equal(
      extractOperationId("/v1/products/prod-1/submissions/draft/package/operations/op-upload-1/"),
      "op-upload-1",
    );
    assert.equal(
      extractOperationId(
        "https://api.addons.microsoftedge.microsoft.com/v1/products/prod-1/submissions/operations/op-pub-2?api-version=1.1",
      ),
      "op-pub-2",
    );
  });

  it("throws when Location header is missing or empty", () => {
    assert.throws(() => extractOperationId(null), /missing a Location header/i);
    assert.throws(() => extractOperationId("   "), /empty Location header/i);
  });
});

describe("publishEdgeAddon validation and dry-run", () => {
  it("passes --dry-run on a valid ZIP without requiring EDGE_* credentials", async () => {
    const { zipPath } = createTempZip();
    const logs = [];
    const result = await publishEdgeAddon({
      zipPath,
      version: "0.1.6",
      productId: "",
      clientId: "",
      apiKey: "",
      dryRun: true,
      logger: (line) => logs.push(line),
    });
    assert.equal(result.dryRun, true);
    assert.equal(result.zipSizeBytes, 8);
    assert.match(logs[0], /\[dry-run\] Validated Edge ZIP archive/);
  });

  it("rejects missing, empty, or non-ZIP files and invalid semver", async () => {
    const { dir, zipPath } = createTempZip(Buffer.from("NOT_A_ZIP_HEADER"));
    await assert.rejects(
      () => publishEdgeAddon({ zipPath: path.join(dir, "missing.zip"), dryRun: true }),
      /not found/i,
    );
    const emptyZip = path.join(dir, "empty.zip");
    fs.writeFileSync(emptyZip, Buffer.alloc(0));
    await assert.rejects(() => publishEdgeAddon({ zipPath: emptyZip, dryRun: true }), /empty/i);
    await assert.rejects(
      () => publishEdgeAddon({ zipPath, dryRun: true }),
      /not a valid ZIP file/i,
    );
    const valid = createTempZip();
    await assert.rejects(
      () => publishEdgeAddon({ zipPath: valid.zipPath, version: "v0.1.6", dryRun: true }),
      /Invalid --version/i,
    );
  });

  it("fails fast in live mode naming every missing EDGE_* credential", async () => {
    const { zipPath } = createTempZip();
    await assert.rejects(
      () =>
        publishEdgeAddon({
          zipPath,
          productId: "",
          clientId: "",
          apiKey: "",
          dryRun: false,
        }),
      /EDGE_PRODUCT_ID, EDGE_CLIENT_ID, EDGE_API_KEY/,
    );
  });
});

describe("publishEdgeAddon v1.1 API flow", () => {
  it("completes the 4-step upload -> poll -> submit -> poll workflow over HTTP", async () => {
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xde, 0xad, 0xbe, 0xef]);
    const { zipPath } = createTempZip(zipBytes);
    const requests = [];
    let uploadPolls = 0;
    let publishPolls = 0;

    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      requests.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        clientId: req.headers["x-clientid"],
        contentType: req.headers["content-type"],
        body,
      });

      if (req.method === "POST" && req.url === "/v1/products/prod-guid/submissions/draft/package") {
        res.writeHead(202, { Location: "op-upload-123" });
        res.end();
        return;
      }
      if (
        req.method === "GET" &&
        req.url === "/v1/products/prod-guid/submissions/draft/package/operations/op-upload-123"
      ) {
        uploadPolls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "op-upload-123",
            status: uploadPolls < 2 ? "InProgress" : "Succeeded",
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/v1/products/prod-guid/submissions") {
        res.writeHead(202, {
          Location: "/v1/products/prod-guid/submissions/operations/op-publish-456",
        });
        res.end();
        return;
      }
      if (
        req.method === "GET" &&
        req.url === "/v1/products/prod-guid/submissions/operations/op-publish-456"
      ) {
        publishPolls += 1;
        res.writeHead(202, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "op-publish-456",
            status: publishPolls < 2 ? "InProgress" : "Succeeded",
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    try {
      const result = await publishEdgeAddon({
        zipPath,
        version: "0.1.6",
        notes: "Release v0.1.6 notes",
        apiBaseUrl: `http://127.0.0.1:${addr.port}`,
        productId: "prod-guid",
        clientId: "client-id-secret",
        apiKey: "api-key-super-secret",
        pollIntervalMs: 1,
        retryBaseDelayMs: 1,
        timeoutMs: 5_000,
        logger: () => {},
      });

      assert.equal(result.dryRun, false);
      assert.equal(result.uploadOperationId, "op-upload-123");
      assert.equal(result.publishOperationId, "op-publish-456");

      assert.equal(requests.length, 6);
      assert.equal(requests[0].auth, "ApiKey api-key-super-secret");
      assert.equal(requests[0].clientId, "client-id-secret");
      assert.equal(requests[0].contentType, "application/zip");
      assert.deepEqual(requests[0].body, zipBytes);

      assert.equal(requests[3].contentType, "application/json");
      assert.deepEqual(JSON.parse(requests[3].body.toString("utf8")), {
        notes: "Release v0.1.6 notes",
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("retries transient HTTP 503 responses and surfaces InProgressSubmission clearly", async () => {
    const { zipPath } = createTempZip();
    let uploadAttempts = 0;

    const fakeFetch = async (url) => {
      if (url.endsWith("/submissions/draft/package")) {
        uploadAttempts += 1;
        if (uploadAttempts === 1) {
          return new Response("Temporary outage", { status: 503 });
        }
        return new Response("", {
          status: 202,
          headers: { location: "op-up-1" },
        });
      }
      if (url.endsWith("/operations/op-up-1")) {
        return new Response(
          JSON.stringify({
            status: "Failed",
            errorCode: "InProgressSubmission",
            message: "Another submission is already in progress.",
            errors: [{ message: "Active review pending." }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("unexpected", { status: 404 });
    };

    await assert.rejects(
      () =>
        publishEdgeAddon({
          zipPath,
          productId: "prod-1",
          clientId: "client-1",
          apiKey: "key-1",
          fetchImpl: fakeFetch,
          sleepImpl: async () => {},
          retryBaseDelayMs: 1,
          pollIntervalMs: 1,
          logger: () => {},
        }),
      /InProgressSubmission.*Wait for the existing submission/i,
    );
    assert.equal(uploadAttempts, 2);
  });

  it("redacts API key and client ID from upstream error messages and enforces timeouts", async () => {
    const { zipPath } = createTempZip();
    const secretKey = "SUPER_SECRET_EDGE_API_KEY";
    const secretClient = "SUPER_SECRET_EDGE_CLIENT_ID";

    assert.equal(
      redactSecrets(`bad ${secretKey} / ${secretClient}`, [secretKey, secretClient]),
      "bad [REDACTED] / [REDACTED]",
    );

    await assert.rejects(
      () =>
        publishEdgeAddon({
          zipPath,
          productId: "prod-1",
          clientId: secretClient,
          apiKey: secretKey,
          fetchImpl: async () =>
            new Response(`Forbidden for ${secretKey} (${secretClient})`, { status: 403 }),
          sleepImpl: async () => {},
          retryBaseDelayMs: 1,
          logger: () => {},
        }),
      (err) => {
        assert.match(err.message, /HTTP 403/);
        assert.ok(!err.message.includes(secretKey), "API key leaked in error message");
        assert.ok(!err.message.includes(secretClient), "Client ID leaked in error message");
        assert.match(err.message, /\[REDACTED\]/);
        return true;
      },
    );

    let tick = 0;
    await assert.rejects(
      () =>
        publishEdgeAddon({
          zipPath,
          productId: "prod-1",
          clientId: secretClient,
          apiKey: secretKey,
          fetchImpl: async (url) => {
            if (url.endsWith("/submissions/draft/package")) {
              return new Response("", { status: 202, headers: { location: "op-slow" } });
            }
            return new Response(JSON.stringify({ status: "InProgress" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          },
          nowImpl: () => {
            tick += 50;
            return tick;
          },
          sleepImpl: async () => {},
          pollIntervalMs: 1,
          timeoutMs: 100,
          logger: () => {},
        }),
      /Timed out after 100ms/i,
    );
  });
});
