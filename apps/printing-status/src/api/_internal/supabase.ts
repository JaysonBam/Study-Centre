type EnvRecord = {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
};

const readPublicConfig = () => {
  const env = (import.meta as ImportMeta & { env?: EnvRecord }).env;
  const supabaseUrl = env?.VITE_SUPABASE_URL?.trim();
  const supabaseAnonKey = env?.VITE_SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      'Missing Supabase environment variables: VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set.',
    );
  }

  return {
    normalizedSupabaseUrl: supabaseUrl.replace(/\/+$/, ''),
    supabaseAnonKey,
  };
};

export async function invokePublicRpc<T>(
  functionName: string,
  params: Record<string, unknown>,
  config?: { url: string; anonKey: string },
): Promise<{ data: T | null; error: Error | null }> {
  try {
    const { normalizedSupabaseUrl, supabaseAnonKey } = config
      ? { normalizedSupabaseUrl: config.url.replace(/\/+$/, ''), supabaseAnonKey: config.anonKey }
      : readPublicConfig();

    const response = await fetch(`${normalizedSupabaseUrl}/rest/v1/rpc/${functionName}`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        message?: string;
        error?: string;
      } | null;
      return {
        data: null,
        error: new Error(
          errorBody?.message ||
            errorBody?.error ||
            `RPC ${functionName} failed with status ${response.status}.`,
        ),
      };
    }

    const data = (await response.json()) as T;
    return { data, error: null };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error : new Error(`RPC ${functionName} request failed.`),
    };
  }
}
