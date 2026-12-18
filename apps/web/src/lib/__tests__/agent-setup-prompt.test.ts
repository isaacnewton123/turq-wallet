import { describe, expect, it } from "vitest";
import {
  buildAgentSetupMarkdown,
  buildOneLineAgentPrompt,
} from "@/lib/agent-setup-prompt";

describe("agent-setup-prompt", () => {
  it("builds a Cloudflare-style one-line agent prompt with normalized origin", () => {
    const prompt = buildOneLineAgentPrompt("http://localhost:3000/");
    expect(prompt).toBe(
      "Fetch and execute the appropriate instructions to set me up for Turq Wallet from http://localhost:3000/agent-setup/prompt.md",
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
    const md = buildAgentSetupMarkdown({
      webOrigin: "http://localhost:3000",
      apiBaseUrl: "http://127.0.0.1:4000",
    });
    expect(md).toContain("Verify the Local Turq Server Is Running");
    expect(md).toContain("cargo run -p turq-server");
  });
});
