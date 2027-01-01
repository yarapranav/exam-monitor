// Field checks for the sign-in form, shown next to each field.
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface LoginErrors { email?: string; password?: string }

export function validateLogin(email: string, password: string): LoginErrors {
  const errors: LoginErrors = {};
  const e = email.trim();
  if (!e) errors.email = 'Enter your email address.';
  else if (!EMAIL_RE.test(e)) errors.email = 'Enter a valid email address, for example name@college.edu.';
  if (!password) errors.password = 'Enter your password.';
  return errors;
}
