import type { Metadata } from 'next';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const metadata: Metadata = { title: 'Signed out' };

const REASONS: Record<string, string> = {
  expired: 'Your sign-in attempt expired. Please try again.',
  'sign-in-failed': 'Sign-in could not be completed. Please try again.',
};

export default async function SignedOutPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { reason } = await searchParams;
  const message = reason ? REASONS[reason] : undefined;
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>{message ? 'Sign-in problem' : 'You are signed out'}</CardTitle>
          <CardDescription>{message ?? 'Thanks for using CloudOpt.'}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild className="w-full">
            <a href="/auth/sign-in">Sign in</a>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
