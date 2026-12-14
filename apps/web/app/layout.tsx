import { Bell, ChartLine, Cloud, LayoutDashboard, Lightbulb, Settings } from 'lucide-react';
import type { Metadata } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { ApiStatusBadge } from '@/components/api-status';
import { Badge } from '@/components/ui/badge';
import { Providers } from './providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'CloudOpt', template: '%s · CloudOpt' },
  description: 'Multi-cloud cost visibility and optimisation for AWS, Azure and GCP.',
};

const NAV = [
  { label: 'Dashboard', icon: LayoutDashboard, href: '/', ready: true },
  { label: 'Cost explorer', icon: ChartLine, ready: false },
  { label: 'Recommendations', icon: Lightbulb, ready: false },
  { label: 'Cloud connections', icon: Cloud, ready: false },
  { label: 'Budgets & alerts', icon: Bell, ready: false },
  { label: 'Settings', icon: Settings, ready: false },
];

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Render per request so the CSP nonce from proxy.ts is applied to Next.js scripts.
  await connection();

  return (
    <html lang="en">
      <body className="min-h-screen">
        <Providers>
          <div className="flex min-h-screen">
            <aside className="bg-muted/40 hidden w-60 shrink-0 border-r md:block">
              <div className="flex h-14 items-center border-b px-5 font-semibold">CloudOpt</div>
              <nav aria-label="Main" className="flex flex-col gap-1 p-3 text-sm">
                {NAV.map(({ label, icon: Icon, href, ready }) =>
                  ready ? (
                    <a
                      key={label}
                      href={href}
                      aria-current="page"
                      className="bg-accent flex items-center gap-2 rounded-md px-3 py-2 font-medium"
                    >
                      <Icon className="size-4" aria-hidden />
                      {label}
                    </a>
                  ) : (
                    <span
                      key={label}
                      aria-disabled="true"
                      className="text-muted-foreground flex items-center gap-2 rounded-md px-3 py-2"
                    >
                      <Icon className="size-4" aria-hidden />
                      {label}
                      <Badge variant="outline" className="ml-auto">
                        Soon
                      </Badge>
                    </span>
                  ),
                )}
              </nav>
            </aside>
            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex h-14 items-center justify-between border-b px-6">
                <span className="font-semibold md:hidden">CloudOpt</span>
                <span className="text-muted-foreground hidden text-sm md:block">
                  Local workspace
                </span>
                <ApiStatusBadge />
              </header>
              <main className="flex-1 p-6">{children}</main>
            </div>
          </div>
        </Providers>
      </body>
    </html>
  );
}
