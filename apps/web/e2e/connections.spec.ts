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
    await switcher.selectOption({ label: 'Acme Corp' });
    await expect(page.getByTestId('active-role')).toHaveText('Owner');
  }
}

test('an owner adds an AWS connection and gets read-only setup steps', async ({ page }) => {
  const name = `AWS e2e ${Date.now()}`;
  await signInAsAlice(page);
  await page.getByRole('link', { name: 'Cloud connections' }).click();
  await page.getByRole('link', { name: 'Add connection' }).click();

  await page.getByLabel('Connection name').fill(name);
  await page.getByLabel('AWS account ID').fill('12345'); // invalid first
  await page.getByLabel('S3 bucket for the cost export').fill('acme-cost-exports');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();
  await expect(page.getByText('AWS account IDs are 12 digits')).toBeVisible();

  await page.getByLabel('AWS account ID').fill('123456789012');
  await page.getByRole('button', { name: 'Save and show setup steps' }).click();

  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.getByText('Waiting for setup')).toBeVisible();
  await expect(page.getByRole('note')).toContainText('placeholders'); // dev: no platform identity
  await expect(page.getByTestId('steps')).toContainText('123456789012');
  await expect(page.getByText('cloudopt-aws.json', { exact: true })).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('cloudopt-aws.json');

  await page.getByRole('link', { name: 'Cloud connections' }).click();
  await expect(page.getByTestId('connections')).toContainText(name);

  // As a Viewer in Globex, alice can look but not add.
  await page.getByLabel('Organisation').selectOption({ label: 'Globex' });
  await expect(page.getByTestId('active-role')).toHaveText('Viewer');
  await page.goto('/connections');
  await expect(page.getByRole('heading', { level: 1, name: 'Cloud connections' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add connection' })).toHaveCount(0);
  await expect(page.getByText(name)).toHaveCount(0);

  // Back in Acme, delete it.
  await page.getByLabel('Organisation').selectOption({ label: 'Acme Corp' });
  await expect(page.getByTestId('active-role')).toHaveText('Owner');
  await page.goto('/connections');
  await page.getByRole('link', { name }).click();
  await page.getByRole('button', { name: 'Delete connection' }).click();
  await expect(page).toHaveURL(/\/connections$/);
  await expect(page.getByText(name)).toHaveCount(0);
});
