import { can } from '@finops/auth';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ConnectionForm } from '@/components/connection-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getAppContext } from '@/lib/server/app-context';

export const metadata: Metadata = { title: 'Add cloud connection' };

export default async function NewConnectionPage() {
  const { activeTenant } = await getAppContext();
  if (!activeTenant || !can(activeTenant.role, 'connections:manage')) redirect('/connections');
  return (
    <div className="mx-auto max-w-2xl">
      <Card>
        <CardHeader>
          <CardTitle>Add a cloud connection</CardTitle>
          <CardDescription>
            Enter a few identifiers. Next you get a template that grants CloudOpt read-only access;
            CloudOpt never stores passwords or keys for your cloud.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConnectionForm />
        </CardContent>
      </Card>
    </div>
  );
}
