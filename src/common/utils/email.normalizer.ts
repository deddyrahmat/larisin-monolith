export function normalizeEmail(email: string): string {
  if (!email) return email;
  return email.trim().toLowerCase();
}
