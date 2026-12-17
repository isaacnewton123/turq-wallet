import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { Suspense } from "react";
import { WalletShell } from "@/components/wallet-shell";
import { WalletProvider } from "@/context/wallet-context";
import "./globals.css";

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  display: "swap",
});

const jetBrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Turq Wallet — Post-Quantum Stellar Smart Wallet",
  description:
    "Self-custodial post-quantum Stellar Soroban smart wallet secured by FIPS 204 ML-DSA-65 on Protocol 30 (CAP-0087), with Quantum Audit and scoped AI agent approvals.",
};

export const viewport: Viewport = {
  themeColor: "#070B0E",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${plusJakartaSans.variable} ${jetBrainsMono.variable} h-full antialiased`}
    >
      <body className="min-h-full bg-obsidian text-ink">
        <a href="#main-workspace" className="skip-link">
          Skip to main workspace
        </a>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-obsidian text-sm text-muted">
              Loading Turq Wallet…
            </div>
          }
        >
          <WalletProvider>
            <WalletShell>{children}</WalletShell>
          </WalletProvider>
        </Suspense>
      </body>
    </html>
  );
}
