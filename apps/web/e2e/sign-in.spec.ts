import { expect, type Page, test } from '@playwright/test';
import { Redis } from 'ioredis';

const password = process.env.KC_DEV_USER_PASSWORD ?? '';

async function signIn(page: Page, username: 'alice' | 'bob') {
  await page.goto('/');
  // Signed-out visitors land on the Keycloak login page.
  await expect(page).toHaveURL(/\/realms\/finops\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
  await expect(page).toHaveURL(/localhost:3000\/$/);
}

test.beforeAll(() => {
  expect(password, 'KC_DEV_USER_PASSWORD must be set in .env').not.toBe('');
});

test('alice signs in, switches tenant and signs out', async ({ page }) => {
  await signIn(page, 'alice');

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Acme Corp');
  await expect(page.getByTestId('active-role')).toHaveText('Owner');
  await expect(page.getByTestId('user')).toHaveText('alice@acme.test');
  await expect(page.getByTestId('members')).toContainText('Alice Analyst');
  await expect(page.getByTestId('members')).not.toContainText('Bob Builder');

  await page.getByLabel('Organisation').selectOption({ label: 'Globex' });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Globex');
  await expect(page.getByTestId('active-role')).toHaveText('Viewer');
  await expect(page.getByTestId('members')).toContainText('Bob Builder');

  // The choice is kept in the server-side session.
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Globex');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('You are signed out')).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/realms\/finops\//);
});

test('bob only sees the tenant he belongs to', async ({ page }) => {
  await signIn(page, 'bob');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Globex');
  await expect(page.getByTestId('active-role')).toHaveText('Admin');
  const options = page.getByLabel('Organisation').locator('option');
  await expect(options).toHaveText(['Globex']);
});

test('the session cookie is httpOnly and tokens never reach the browser', async ({ page }) => {
  await signIn(page, 'alice');
  const cookies = await page.context().cookies('http://localhost:3000');
  const session = cookies.find((c) => c.name.endsWith('finops_session'));
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe('Lax');
  const visible = await page.evaluate(() => document.cookie + document.documentElement.outerHTML);
  expect(visible).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.eyJ/); // no JWTs in page or script-visible cookies
});

test('a sign-in that outlived its login flow still completes', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/realms\/finops\/protocol\/openid-connect\/auth/);

  // Simulate the login page being left open past the flow lifetime: drop the pending flow.
  const redis = new Redis(process.env.REDIS_URL ?? '');
  try {
    const keys = await redis.keys('web:oidc-flow:*');
    if (keys.length > 0) await redis.del(...keys);
  } finally {
    redis.disconnect();
  }

  await page.locator('#username').fill('alice');
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();

  // The callback restarts sign-in once; Keycloak's session completes it without a second prompt.
  await expect(page).toHaveURL(/localhost:3000\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Acme Corp');
});
