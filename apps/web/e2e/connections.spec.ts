import { expect, type Page, test } from '@playwright/test';

const password = process.env.KC_DEV_USER_PASSWORD ?? '';

async function signInAsAlice(page: Page) {
  await page.goto('/');
  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // Start in Acme, where alice is Owner.
  const switcher = page.getByLabel('Organisation');
  if (
    (await switcher.inputValue()) !==
    (await switcher.locator('option', { hasText: 'Acme Corp' }).getAttribute('value'))
  ) {
    await switchTo(page, 'Acme Corp', 'Owner');
  }
}

/**
 * Switches organisation and waits for the new role. Retries because a select changed before the
 * page has hydrated does not submit (slow first compiles under `pnpm dev`).
 */
async function switchTo(page: Page, organisation: string, role: string) {
  await expect(async () => {
    await page.getByLabel('Organisation').selectOption({ label: organisation });
    await expect(page.getByTestId('active-role')).toHaveText(role, { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

test('an owner adds an AWS connection and gets read-only setup steps', async ({ page }) => {
  test.setTimeout(90_000);
  const name = `AWS e2e ${Date.now()}`;
  await signInAsAlice(page);
  await page.getByRole('link', { name: 'Cloud connections', exact: true }).click();
  await page.getByRole('link', { name: 'Add connection' }).click();

  await page.getByLabel('Connection name').fill(name);
  await page.getByLabel('AWS account ID').fill('12345'); // invalid first
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();
  await expect(page.getByText('AWS account IDs are 12 digits')).toBeVisible();

  await page.getByLabel('AWS account ID').fill('123456789012');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.getByText('Waiting for setup')).toBeVisible();
  await expect(page.getByRole('note')).toContainText('placeholders'); // dev: no platform identity
  await expect(page.getByTestId('steps')).toContainText('123456789012');
  await expect(page.getByTestId('steps')).toContainText('a daily cost export');
  await expect(page.getByText('cloudopt-aws.json', { exact: true })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('cloudopt-aws.json');

  await page.getByRole('link', { name: 'Cloud connections', exact: true }).click();
  await expect(page.getByTestId('connections')).toContainText(name);

  // The same account again would count its costs twice.
  await page.getByRole('link', { name: 'Add connection' }).click();
  await page.getByLabel('Connection name').fill(`${name} again`);
  await page.getByLabel('AWS account ID').fill('123456789012');
  await page.getByText('I already have one').click();
  await page.getByLabel('S3 bucket of the cost export').fill('acme-cost-exports');
  await page.getByLabel('Export prefix').fill('reports/daily');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();
  await expect(page.getByText('already connected in this organisation')).toBeVisible();

  // As a Viewer in Globex, alice can look but not add.
  await switchTo(page, 'Globex', 'Viewer');
  await page.goto('/connections');
  await expect(page.getByRole('heading', { level: 1, name: 'Cloud connections' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add connection' })).toHaveCount(0);
  await expect(page.getByText(name)).toHaveCount(0);

  // Back in Acme, delete it.
  await switchTo(page, 'Acme Corp', 'Owner');
  await page.goto('/connections');
  await page.getByRole('link', { name }).click();
  await page.getByRole('button', { name: 'Delete connection' }).click();
  await expect(page).toHaveURL(/\/connections$/);
  await expect(page.getByText(name)).toHaveCount(0);
});

test('an owner syncs a connection and sees the loaded billing data', async ({ page }) => {
  test.setTimeout(150_000); // the worker loads three months in the background
  const name = `GCP sync e2e ${Date.now()}`;
  await signInAsAlice(page);
  await page.goto('/connections/new');
  await page.getByText('Google Cloud', { exact: true }).click();
  await page.getByLabel('Connection name').fill(name);
  await page.getByLabel('Billing account ID').fill('01ABCD-234567-89EF01');
  await page.getByLabel('Project with the BigQuery export').fill('acme-billing');
  await page.getByLabel('BigQuery dataset').fill('billing_export');
  await page
    .getByLabel('Detailed usage cost table')
    .fill('gcp_billing_export_resource_v1_01ABCD_234567_89EF01');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.getByTestId('last-sync')).toHaveText('Not synced yet.');

  // The worker loads development sample data (INGESTION_SOURCE=sample).
  await page.getByRole('button', { name: 'Sync now' }).click();
  const runs = page.getByTestId('runs');
  await expect(runs).toContainText('Manual');
  await expect(runs.getByText('Done')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('last-sync')).toContainText('Sample data (development)');
  await expect(page.getByText('Healthy')).toBeVisible();
  const rows = Number(
    (await runs.locator('tbody tr').first().locator('td').nth(3).innerText()).replaceAll(',', ''),
  );
  expect(rows).toBeGreaterThan(0);

  // The dashboard shows the loaded costs.
  const connectionUrl = page.url();
  await page.goto('/');
  await expect(page.getByTestId('current-month').first()).toHaveText(/[1-9]/);
  await expect(page.getByTestId('costs-services').first().locator('tbody tr')).not.toHaveCount(0);
  await page.locator('[data-day]').first().hover();
  await expect(page.getByTestId('day-detail').first()).toContainText('202');
  await page.goto(connectionUrl);

  await page.getByRole('button', { name: 'Delete connection' }).click();
  await expect(page).toHaveURL(/\/connections$/);

  // Regression: the costs of a deleted connection stayed on the dashboard for minutes.
  await expect(async () => {
    await page.goto('/');
    await expect(page.getByText('No cost data yet')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
});

test('an owner scans an AWS account and works through a recommendation', async ({ page }) => {
  test.setTimeout(150_000);
  const name = `AWS scan e2e ${Date.now()}`;
  await signInAsAlice(page);
  await page.goto('/connections/new');
  await page.getByLabel('Connection name').fill(name);
  await page.getByLabel('AWS account ID').fill('210987654321');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  const connectionUrl = page.url();

  // A check that works starts the first scan by itself (INGESTION_SOURCE=sample).
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(page.getByTestId('check-items')).toContainText('Access to the account: OK', {
    timeout: 30_000,
  });
  await expect(page.getByText('Healthy')).toBeVisible();
  await page.getByRole('link', { name: 'Recommendations' }).click();
  const scan = page.getByTestId('scans').getByRole('listitem').filter({ hasText: name });
  await expect(scan).toContainText('checks', { timeout: 60_000 });
  await expect(scan).toContainText('Sample data (development)');
  await expect(page.getByTestId('possible-saving')).toContainText('$');

  await page.getByTestId('pillar-security').click();
  const table = page.getByTestId('recommendations');
  await expect(table).toContainText('Close SSH (22) to the internet in office-access');
  await expect(table).not.toContainText('Stop legacy-reports');
  await expect(table).toContainText('210987654321');
  await expect(table).toContainText(name);
  await page.getByRole('link', { name: 'Show all pillars' }).click();
  await table
    .getByRole('link', { name: /^Stop legacy-reports/ })
    .first()
    .click();

  await expect(page.getByRole('heading', { level: 1 })).toContainText('Stop legacy-reports');
  await expect(page.getByTestId('resources')).toContainText('Average CPU 1.2%');
  await expect(page.getByTestId('resources')).toContainText('Server (EC2)');
  await expect(page.getByTestId('resources')).toContainText(':210987654321:instance/i-');
  await expect(page.getByText('aws ec2 stop-instances')).toBeVisible();
  await page.getByLabel('Note (optional)').fill('needed for the yearly report');
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText('Dismissed', { exact: true })).toBeVisible();
  await expect(page.getByText('needed for the yearly report')).toBeVisible();

  await page.goto(connectionUrl);
  await page.getByRole('button', { name: 'Delete connection' }).click();
  await expect(page).toHaveURL(/\/connections$/);
});
