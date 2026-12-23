/** Emails allowed into the platform console, from YELLY_PLATFORM_ADMINS (comma-separated). */
export function platformAdminEmails(): string[] {
  return (process.env.YELLY_PLATFORM_ADMINS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  return !!email && platformAdminEmails().includes(email.trim().toLowerCase());
}
