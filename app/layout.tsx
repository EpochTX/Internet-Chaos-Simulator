import type { Metadata } from "next";
import "./globals.css";

const siteUrl = new URL(
  "https://internet-chaos-simulator.epochtxdev.chatgpt.site",
);

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: "Internet Chaos Simulator",
  description:
    "在浏览器里模拟高延迟、丢包、DNS 故障、2G 限速和随机请求失败。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
  openGraph: {
    title: "Internet Chaos Simulator",
    description: "把网络调烂，看看网页先坏在哪。",
    type: "website",
    url: siteUrl,
    images: [
      {
        url: "/og.jpg",
        width: 1200,
        height: 630,
        alt: "Internet Chaos Simulator network failure map",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Internet Chaos Simulator",
    description: "把网络调烂，看看网页先坏在哪。",
    images: ["/og.jpg"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
