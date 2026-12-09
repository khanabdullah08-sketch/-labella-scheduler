/* Public contact details. Set VITE_CONTACT_EMAIL / VITE_CONTACT_PHONE at build time (Netlify environment variables) to change them. */
const env = import.meta.env;
export const CONTACT_EMAIL = ((env.VITE_CONTACT_EMAIL as string | undefined) || '').trim() || 'hello@cognitivesystemsplatform.com';
export const CONTACT_PHONE = ((env.VITE_CONTACT_PHONE as string | undefined) || '').trim() || '+91 880 078 8828';
const digits = CONTACT_PHONE.replace(/\D/g, '');
export const PHONE_TEL = `tel:+${digits}`;
export const whatsappLink = (text = 'Hello Cognitive Systems, I would like to know more about your platform.') => `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
