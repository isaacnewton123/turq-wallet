import { describe, expect, it } from "vitest";
import { buildOneLineAgentPrompt } from "../agent-setup-prompt";

describe("buildOneLineAgentPrompt", () => {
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
});
