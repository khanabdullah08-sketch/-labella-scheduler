import { getStore } from '@netlify/blobs';
export const openStore = () => getStore({ name: 'biometric-receiver', consistency: 'strong' });
export const env = () => ({ RECEIVER_ADMIN_TOKEN: process.env.RECEIVER_ADMIN_TOKEN || '' });
