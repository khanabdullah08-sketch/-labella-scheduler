/* Public contact address. Set VITE_CONTACT_EMAIL at build time to change it. */
export const CONTACT_EMAIL = ((import.meta.env.VITE_CONTACT_EMAIL as string | undefined) || '').trim() || 'hello@cognitivesystems.in';
