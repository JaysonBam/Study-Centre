import type { AvailabilityData } from '../types';

const baseUrl = import.meta.env.DEV ? window.location.origin : import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export async function getAvailability(date: string): Promise<AvailabilityData> {
  if (!baseUrl || !anonKey) throw new Error('Supabase credentials missing.');

  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/functions/v1/slots-available-`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ date }),
  }).catch(() => {
    throw new Error('Failed to send a request to the Edge Function');
  });

  if (response.headers.get('x-relay-error') === 'true') {
    throw new Error('Relay Error invoking the Edge Function');
  }
  if (!response.ok) throw new Error('Edge Function returned a non-2xx status code');
  return response.json();
}
