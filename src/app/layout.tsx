import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Prune — Make room for growth",
  description: "A thoughtful look at your Solana tax-loss opportunities.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
