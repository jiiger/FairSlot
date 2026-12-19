import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppHeader } from "@/components/layout/app-header";
import { LoginDialog } from "@/components/layout/login-dialog";
import { Providers } from "@/components/providers";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "FairSlot — 无货币公平时空资源调度平台",
  description: "基于非价格配给与声誉机制的多场景通用时空资源预约、核销与防爽约调度系统",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const demoSwitchEnabled = process.env.ENABLE_DEMO_SWITCH === "true";

  return (
    <html
      lang="zh-CN"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col bg-slate-50 text-slate-900">
        <Providers>
          <AppHeader demoSwitchEnabled={demoSwitchEnabled} />
          <main className="mx-auto w-full min-w-0 max-w-7xl flex-1 overflow-x-clip px-4 py-6 sm:px-6 lg:px-8">
            {children}
          </main>
          <LoginDialog />
        </Providers>
      </body>
    </html>
  );
}
