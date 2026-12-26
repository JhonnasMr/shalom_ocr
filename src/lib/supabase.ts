import { createClient, SupabaseClient } from "@supabase/supabase-js";

export function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  const bucket = process.env.SUPABASE_BUCKET || "boletas";
  const useDateFolder = (process.env.USE_DATE_FOLDER ?? "true").toLowerCase() !== "false";

  if (!url || !key) {
    throw new Error(
      "Faltan variables de entorno de Supabase (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY o SUPABASE_ANON_KEY)."
    );
  }

  return { url, key, bucket, useDateFolder };
}

export function createServerSupabaseClient(): {
  supabase: SupabaseClient;
  bucket: string;
  useDateFolder: boolean;
} {
  const { url, key, bucket, useDateFolder } = getSupabaseConfig();
  const supabase = createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return { supabase, bucket, useDateFolder };
}
