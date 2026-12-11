import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rhythm Hoops",
  description: "A rhythm-action 5v5 basketball game. Chain beat-synced moves, ignite Overdrive, play to your own music.",
};

export const viewport: Viewport = { themeColor: "#07050f" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
