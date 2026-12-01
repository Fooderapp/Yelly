/** Emails allowed into the platform console, from YELLY_PLATFORM_ADMINS (comma-separated). */
export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const admins = (process.env.YELLY_PLATFORM_ADMINS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return admins.includes(email.trim().toLowerCase());
}
