import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AskDocs',
  description: 'Ask questions about your own documents and see where every answer came from.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
