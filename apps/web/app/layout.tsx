import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'CloudOpt', template: '%s · CloudOpt' },
  description: 'Multi-cloud cost visibility and optimisation for AWS, Azure and GCP.',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Render per request so the CSP nonce from proxy.ts is applied to Next.js scripts.
  await connection();

  return (
    <html lang="en">
      <body className="min-h-screen">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
