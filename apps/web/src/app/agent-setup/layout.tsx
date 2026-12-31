import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Assistant Setup",
};

export default function AgentSetupLayout({ children }: { children: React.ReactNode }) {
  return children;
}
