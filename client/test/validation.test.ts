import { describe, expect, test } from 'vitest';
import { validateLogin } from '../src/lib/validation';

describe('F-08 sign-in field errors', () => {
  test('empty fields', () => {
    expect(validateLogin('', '')).toEqual({ email: 'Enter your email address.', password: 'Enter your password.' });
    expect(validateLogin('   ', 'x').email).toBe('Enter your email address.');
  });

  test('email format', () => {
    for (const bad of ['abc', 'a@b', 'a b@c.d', '@c.de', 'a@.']) expect(validateLogin(bad, 'x').email).toMatch(/valid email/);
    for (const good of ['a@b.co', ' name.surname@college.edu ', 'x+1@sub.domain.org']) expect(validateLogin(good, 'x')).toEqual({});
  });

  test('password is not trimmed or otherwise judged', () => {
    expect(validateLogin('a@b.co', ' ')).toEqual({});
  });
});
