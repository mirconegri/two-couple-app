import Constants from 'expo-constants';

interface AppExtra {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  eas?: { projectId?: string };
}

const extra = (Constants.expoConfig?.extra ?? {}) as AppExtra;

// `.env` wins so a fresh clone points at its own Supabase project after
// filling in `.env`. The committed `app.json` values are only a fallback
// for builds without a `.env`, such as EAS cloud builds.
export const SUPABASE_URL: string =
  process.env.EXPO_PUBLIC_SUPABASE_URL || extra.supabaseUrl || '';

export const SUPABASE_ANON_KEY: string =
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || extra.supabaseAnonKey || '';

export const EAS_PROJECT_ID: string =
  extra.eas?.projectId || process.env.EAS_PROJECT_ID || '';
