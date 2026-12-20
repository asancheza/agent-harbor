import type { Metadata } from "next";
import Script from "next/script";
import "../styles/theme.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Harbor | Sandboxes para agentes",
  description: "Un workspace persistente. Computo solo cuando lo necesitas.",
  icons: { icon: "/design/mark.svg" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" data-theme="dark" suppressHydrationWarning>
      <body><Script src="/design/theme-init.js" strategy="beforeInteractive" />{children}<span id="theme-status" role="status" className="sr-only" /></body>
    </html>
  );
}
