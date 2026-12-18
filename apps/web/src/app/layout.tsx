import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Space_Grotesk, Space_Mono } from "next/font/google";
import { Suspense } from "react";
import { WalletShell } from "@/components/wallet-shell";
import { WalletProvider } from "@/context/wallet-context";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["600", "700"],
  display: "swap",
});

const instrumentSans = Instrument_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  display: "swap",
});

const spaceMono = Space_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "700"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Turq Wallet — Post-Quantum Stellar Smart Wallet",
  description:
    "Self-custodial post-quantum Stellar Soroban smart wallet secured by FIPS 204 ML-DSA-65 on Protocol 30 (CAP-0087), with Quantum Audit and scoped AI agent approvals.",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F6FAF9" },
    { media: "(prefers-color-scheme: dark)", color: "#101414" },
  ],
  colorScheme: "dark light",
};

const THEME_INIT_SCRIPT = `(function(){try{if(localStorage.getItem('turq_theme')==='light'){document.documentElement.classList.remove('dark');}else{document.documentElement.classList.add('dark');}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`dark ${spaceGrotesk.variable} ${instrumentSans.variable} ${spaceMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full bg-surface text-ink font-sans">
        <a href="#main-workspace" className="skip-link">
          Skip to main workspace
        </a>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-surface text-sm text-muted">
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
