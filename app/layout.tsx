import type { Metadata, Viewport } from "next";
import { Anek_Latin } from "next/font/google";
import type { ReactNode } from "react";
import "@/styles/tokens.css";
import "./globals.css";

const anek = Anek_Latin({ subsets: ["latin"], variable: "--font", display: "swap" });

export const metadata: Metadata = {
  title: "Twiggy Genie: say what you want to eat",
  description: "Order food by chat or voice, in English or Hinglish. Every dish is checked against your diet and allergies, and nothing is ordered until you say yes.",
};
export const viewport: Viewport = { themeColor: "#f8fbf8", interactiveWidget: "resizes-content" };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" className={anek.variable}><body>{children}</body></html>;
}
