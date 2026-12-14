// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { allowsInsecureIssuer, safeReturnTo } from './oidc';

describe('safeReturnTo', () => {
  it.each([
    ['/', '/'],
    ['/costs?x=1', '/costs?x=1'],
    [null, '/'],
    [undefined, '/'],
    ['', '/'],
    ['https://evil.test', '/'],
    ['//evil.test', '/'],
    ['/\\evil.test', '/'],
    ['javascript:alert(1)', '/'],
  ])('%j → %j', (input, expected) => {
    expect(safeReturnTo(input)).toBe(expected);
  });
});

describe('allowsInsecureIssuer', () => {
  it.each([
    ['http://localhost:8080/realms/finops', true],
    ['http://127.0.0.1:8080/realms/finops', true],
    ['http://[::1]:8080/realms/finops', true],
    ['http://keycloak.example.com/realms/finops', false],
    ['http://localhost.evil.test/realms/finops', false],
    ['https://login.example.com/realms/finops', false],
  ])('%s → %s', (issuer, expected) => {
    expect(allowsInsecureIssuer(new URL(issuer))).toBe(expected);
  });
});
