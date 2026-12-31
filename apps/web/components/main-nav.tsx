'use client';

import { Bell, ChartLine, Cloud, LayoutDashboard, Lightbulb, Settings } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const NAV = [
  { label: 'Dashboard', icon: LayoutDashboard, href: '/' },
  { label: 'Cost explorer', icon: ChartLine },
  { label: 'Recommendations', icon: Lightbulb, href: '/recommendations' },
  { label: 'Cloud connections', icon: Cloud, href: '/connections' },
  { label: 'Budgets & alerts', icon: Bell },
  { label: 'Settings', icon: Settings },
];

export function MainNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-1 p-3 text-sm">
      {NAV.map(({ label, icon: Icon, href }) => {
        if (!href) {
          return (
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
          );
        }
        const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
        return (
          <Link
            key={label}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'hover:bg-accent flex items-center gap-2 rounded-md px-3 py-2',
              active && 'bg-accent font-medium',
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
