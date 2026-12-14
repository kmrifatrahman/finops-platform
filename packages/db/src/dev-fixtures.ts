// Local development identities. The subjects match the fixed user ids in
// deploy/keycloak/finops-realm.json, so seeded memberships line up with Keycloak sign-ins.
export const DEV_USERS = {
  alice: {
    subject: '0b6f2d1e-4c1a-4e7e-9a51-1d2f3c4b5a61',
    email: 'alice@acme.test',
    displayName: 'Alice Analyst',
  },
  bob: {
    subject: '7c9e8d2a-2b3f-4f6a-8e1d-5a4b3c2d1e0f',
    email: 'bob@globex.test',
    displayName: 'Bob Builder',
  },
} as const;

export const DEV_TENANTS = {
  acme: { id: 'a0000000-0000-4000-8000-000000000001', name: 'Acme Corp', slug: 'acme' },
  globex: { id: 'a0000000-0000-4000-8000-000000000002', name: 'Globex', slug: 'globex' },
} as const;
