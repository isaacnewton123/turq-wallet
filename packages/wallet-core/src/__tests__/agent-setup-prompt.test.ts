import { describe, expect, it } from "vitest";
import { buildAgentSetupMarkdown, buildOneLineAgentPrompt } from "../agent-setup-prompt";

describe("agent-setup-prompt", () => {
  it("strips a trailing slash from the web origin", () => {
    expect(buildOneLineAgentPrompt("http://localhost:3000/")).toBe(
      "Fetch and execute the appropriate instructions to set me up for Turq Wallet from http://localhost:3000/agent-setup/prompt.md",
    );
  });

  it("preserves a clean web origin without a trailing slash", () => {
    expect(buildOneLineAgentPrompt("https://app.turqwallet.xyz")).toBe(
      "Fetch and execute the appropriate instructions to set me up for Turq Wallet from https://app.turqwallet.xyz/agent-setup/prompt.md",
    );
  });

  it("renders machine-readable markdown with browser pairing and MCP config instructions", () => {
    const md = buildAgentSetupMarkdown({
      webOrigin: "https://wallet.example.com/",
      apiBaseUrl: "https://api.example.com/",
    });

    expect(md).toContain("https://api.example.com/api/v1/pairing/start");
    expect(md).toContain("https://api.example.com/api/v1/pairing/<pairing_id>/poll");
    expect(md).toContain("https://api.example.com/mcp");
    expect(md).toContain("Verify the Turq Relayer & MCP API Is Reachable");
    expect(md).not.toContain("cargo run -p turq-server");
    expect(md).toContain("Claude Code");
    expect(md).toContain("Claude Desktop");
    expect(md).toContain("Cursor");
    expect(md).toContain("turq_get_wallet_overview");
    expect(md).toContain("NEVER ask the user for their 24-word recovery phrase");
  });

  it("renders local server start hint when apiBaseUrl is loopback", () => {
    for (const loopbackUrl of [
      "http://127.0.0.1:4000",
      "http://localhost:4000",
      "http://wallet.localhost:4000",
      "http://[::1]:4000",
    ]) {
      const md = buildAgentSetupMarkdown({
        webOrigin: "http://localhost:3000",
        apiBaseUrl: loopbackUrl,
      });
      expect(md).toContain("Verify the Local Turq Server Is Running");
      expect(md).toContain("cargo run -p turq-server");
    }
  });
});
