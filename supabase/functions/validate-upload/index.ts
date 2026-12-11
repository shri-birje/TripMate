// Supabase Edge Function: server-side check of every picture uploaded to the private buckets "avatars" and "trip-covers".
// A Database Webhook calls it on INSERT into storage.objects. All rules are in handler.ts; this file only wires the Supabase clients.
// Deploy with JWT verification OFF and the webhook secret ON (see docs/DEPLOYMENT.md, "Server-side image validation").
// @ts-nocheck - this file runs on Deno (Supabase Edge Functions), not in the app's TypeScript project.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { handleUpload } from './handler.ts';

const url = Deno.env.get('SUPABASE_URL')!;
// Provided to every Edge Function by the platform. Used only server-side; never in the app, never logged.
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const secret = Deno.env.get('UPLOAD_WEBHOOK_SECRET');
// "observe" logs would-be rejections without removing anything; "enforce" (the default) removes invalid files. Set VALIDATE_UPLOAD_MODE in Secrets.
const enforce = Deno.env.get('VALIDATE_UPLOAD_MODE') !== 'observe';

const sb = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve((req) =>
  handleUpload(req, {
    secret,
    enforce,
    log: (entry) => console.log(JSON.stringify(entry)), // only event names, buckets and reasons: no user ids, no file names
    storage: {
      download: async (bucket, name) => {
        const r = await sb.storage.from(bucket).download(name);
        return { data: r.data ?? null, error: r.error ? { message: r.error.message, statusCode: (r.error as { statusCode?: string }).statusCode } : null };
      },
      remove: async (bucket, names) => {
        const r = await sb.storage.from(bucket).remove(names);
        return { error: r.error ? { message: r.error.message, statusCode: (r.error as { statusCode?: string }).statusCode } : null };
      },
    },
    pointers: {
      clearAvatarIf: async (name) => {
        const r = await sb.from('profiles').update({ avatar_path: null }, { count: 'exact' }).eq('avatar_path', name);
        return { count: r.count ?? 0, error: r.error ? { message: r.error.message, statusCode: r.error.code } : null };
      },
      clearCoverIf: async (name) => {
        const r = await sb.from('trips').update({ cover_image_path: null }, { count: 'exact' }).eq('cover_image_path', name);
        return { count: r.count ?? 0, error: r.error ? { message: r.error.message, statusCode: r.error.code } : null };
      },
    },
  }),
);
