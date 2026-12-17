import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AVH SourceQC — Lọc Source & Kiểm Định Chất Lượng Video Tự Động',
  description:
    'Hệ thống đọc link Google Drive và tự động phát hiện clip lỗi, hỏng, quá ngắn 1s, màn hình đen, mờ out-of-focus, giật lag cho team AVH.',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <script src="https://accounts.google.com/gsi/client" async defer />
      </head>
      <body className="min-h-screen bg-[#09090b] font-sans text-zinc-100 antialiased selection:bg-sky-500/30 selection:text-sky-200">
        {children}
      </body>
    </html>
  );
}

