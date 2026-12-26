export function buildOneLineAgentPrompt(webOrigin: string): string {
  const cleanOrigin = webOrigin.replace(/\/$/, "");
  return `Fetch and execute the appropriate instructions to set me up for Turq Wallet from ${cleanOrigin}/agent-setup/prompt.md`;
}
