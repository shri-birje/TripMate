// Supabase Edge Function: server-side check of every picture uploaded to the private buckets "avatars" and "trip-covers".
// Triggered by a Database Webhook on INSERT into storage.objects. If the stored bytes are not a sane JPEG (see jpegCheck.ts), the file is deleted and any
// pointer to it (profile photo, trip cover) is cleared. Setup: docs/SECURITY.md ("Server-side image validation").
// @ts-nocheck - this file runs on Deno (Supabase Edge Functions), not in the app's TypeScript project.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { LIMITS, checkJpeg } from './jpegCheck.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!; // provided to every Edge Function by the platform; never put in the app
const secret = Deno.env.get('UPLOAD_WEBHOOK_SECRET');

Deno.serve(async (req) => {
  // only our own webhook may call this: it sends the shared secret in a header
  if (!secret || req.headers.get('x-webhook-secret') !== secret) return new Response('forbidden', { status: 403 });
  let body: { type?: string; table?: string; schema?: string; record?: { bucket_id?: string; name?: string } };
  try { body = await req.json(); } catch { return new Response('bad request', { status: 400 }); }
  const bucket = body.record?.bucket_id;
  const name = body.record?.name;
  if (body.type !== 'INSERT' || body.schema !== 'storage' || body.table !== 'objects' || !bucket || !name || !(bucket in LIMITS)) return new Response('ignored', { status: 200 });

  const sb = createClient(url, serviceKey, { auth: { persistSession: false } });
  const file = await sb.storage.from(bucket).download(name);
  if (file.error || !file.data) return new Response('could not read', { status: 500 }); // the webhook may retry
  const verdict = checkJpeg(new Uint8Array(await file.data.arrayBuffer()), LIMITS[bucket]);
  if (verdict.ok) return new Response('ok', { status: 200 });

  await sb.storage.from(bucket).remove([name]);
  if (bucket === 'avatars') await sb.from('profiles').update({ avatar_path: null }).eq('avatar_path', name);
  else await sb.from('trips').update({ cover_image_path: null }).eq('cover_image_path', name);
  console.warn(JSON.stringify({ event: 'upload_rejected', bucket, reason: verdict.reason })); // no user id, no file name
  return new Response('rejected', { status: 200 });
});
