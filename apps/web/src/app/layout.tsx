import { WalletProvider } from "@turq/wallet-ui/context/wallet-context";
import { SkipLink } from "@turq/wallet-ui/skip-link";
import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { headers } from "next/headers";
import { Suspense } from "react";
import { WalletShell } from "@/components/wallet-shell";
import { WebPlatformProvider } from "@/components/web-platform-provider";
import { getPreconnectOrigins, resolveRequestOrigin } from "@/lib/runtime-config";
import { CSP_NONCE_HEADER } from "@/proxy";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL("https://app.turqwallet.xyz"),
  title: {
    default: "Turq Wallet | Post-Quantum Stellar Smart Wallet",
    template: "%s | Turq Wallet",
  },
  description:
    "Self-custodial Stellar smart wallet using FIPS 204 ML-DSA-65 on Protocol 30 (CAP-0087), with classic account audits and scoped AI assistant approvals.",
  alternates: {
    canonical: "https://app.turqwallet.xyz",
  },
  openGraph: {
    type: "website",
    url: "https://app.turqwallet.xyz",
    siteName: "Turq Wallet",
    title: "Turq Wallet | Post-Quantum Stellar Smart Wallet",
    description:
      "Self-custodial Stellar smart wallet using FIPS 204 ML-DSA-65 on Protocol 30 (CAP-0087), with classic account audits and scoped AI assistant approvals.",
  },
  appleWebApp: {
    title: "Turq Wallet",
  },
  other: {
    "text-scale": "scale",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f7fa" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
  colorScheme: "light dark",
};

const THEME_INIT_SCRIPT = `(function(){try{var s=localStorage.getItem('turq_theme');if(s==='light'||s==='dark'){var m=document.querySelector('meta[name="color-scheme"]');if(!m){m=document.createElement('meta');m.name='color-scheme';document.head.appendChild(m);}m.content=s;var c=s==='dark'?'#000000':'#f5f7fa';var ts=document.querySelectorAll('meta[name="theme-color"]');if(ts.length){ts[0].removeAttribute('media');ts[0].setAttribute('content',c);for(var i=1;i<ts.length;i++){ts[i].setAttribute('media','not all');ts[i].setAttribute('content',c);}}else if(document.head){var t=document.createElement('meta');t.setAttribute('name','theme-color');t.setAttribute('content',c);document.head.appendChild(t);}}}catch(e){}})();`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const nonce = requestHeaders.get(CSP_NONCE_HEADER) ?? undefined;
  const currentOrigin = resolveRequestOrigin(requestHeaders, metadata.metadataBase);
  const preconnectOrigins = getPreconnectOrigins(currentOrigin);

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${plusJakarta.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <head>
        {preconnectOrigins.map((origin) => (
          <link key={origin} rel="preconnect" href={origin} crossOrigin="anonymous" />
        ))}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full bg-surface text-ink font-sans">
        <SkipLink />
        <Suspense
          fallback={
            <main
              id="main-workspace"
              tabIndex={-1}
              className="flex min-h-dvh items-center justify-center bg-surface text-sm text-muted"
            >
              Loading Turq Wallet…
            </main>
          }
        >
          <WebPlatformProvider>
            <WalletProvider>
              <WalletShell>{children}</WalletShell>
            </WalletProvider>
          </WebPlatformProvider>
        </Suspense>
      </body>
    </html>
  );
}
