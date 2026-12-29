import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Agent Setup",
};

export default function AgentSetupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
