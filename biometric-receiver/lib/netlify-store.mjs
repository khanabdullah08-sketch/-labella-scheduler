import { getStore } from '@netlify/blobs';
export const openStore = () => getStore({ name: 'biometric-receiver', consistency: 'strong' });
// Only these two variables are read. DEMO_SUPABASE_ANON_KEY is the isolated demo database's public anon key.
export const env = () => ({ RECEIVER_ADMIN_TOKEN: process.env.RECEIVER_ADMIN_TOKEN || '',
                            DEMO_SUPABASE_ANON_KEY: process.env.DEMO_SUPABASE_ANON_KEY || '' });
