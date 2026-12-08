/**
 * Legal acceptance, as the app sees it. The database is the authority (migration #18): it records acceptance per person and per version and,
 * once enforcement is switched on, refuses to let someone who has not accepted the CURRENT versions create trips, expenses and so on.
 * This file only reads that state and asks the database to record an explicit acceptance. It never decides anything itself.
 */
export type LegalKind = 'terms' | 'privacy';

export interface LegalClient {
  rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
  from(table: string): {
    select(columns: string): { eq(column: string, value: boolean): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
  };
}

export type LegalState =
  | { kind: 'not_installed' } // the live database has not had migration #18 yet: nothing to ask, nobody is locked out
  | { kind: 'error'; message: string; network: boolean }
  | { kind: 'ready'; termsVersion: string; privacyVersion: string; accepted: boolean };

const MISSING = new Set(['PGRST202', '42883', 'PGRST205', '42P01']);
const isNetwork = (m: string) => /failed to fetch|network|timeout/i.test(m);

interface StatusRow {
  kind: string;
  current_version: string;
  accepted: boolean;
}
const isRow = (r: unknown): r is StatusRow =>
  typeof r === 'object' && r !== null && typeof (r as StatusRow).kind === 'string' && typeof (r as StatusRow).current_version === 'string' && typeof (r as StatusRow).accepted === 'boolean';

export async function readLegalState(client: LegalClient): Promise<LegalState> {
  try {
    const { data, error } = await client.rpc('legal_status');
    if (error) {
      if (error.code && MISSING.has(error.code)) return { kind: 'not_installed' };
      const message = error.message ?? 'Could not check your agreement.';
      return { kind: 'error', message, network: isNetwork(message) };
    }
    if (!Array.isArray(data) || !data.every(isRow)) return { kind: 'error', message: 'Unexpected answer from the server.', network: false };
    const by = new Map(data.map((r) => [r.kind, r] as const));
    const terms = by.get('terms');
    const privacy = by.get('privacy');
    // a missing document in the answer is a server problem, never "accepted"
    if (!terms || !privacy) return { kind: 'error', message: 'The server did not list every document.', network: false };
    return { kind: 'ready', termsVersion: terms.current_version, privacyVersion: privacy.current_version, accepted: terms.accepted && privacy.accepted };
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not check your agreement.';
    return { kind: 'error', message, network: isNetwork(message) };
  }
}

/** The versions currently in force, readable before sign-in (used by the sign-up form to say exactly what is being accepted). */
export async function readCurrentVersions(client: LegalClient): Promise<{ terms: string; privacy: string } | null> {
  try {
    const { data, error } = await client.from('legal_documents').select('kind, version').eq('is_current', true);
    if (error || !Array.isArray(data)) return null;
    const rows = data as { kind?: unknown; version?: unknown }[];
    const t = rows.find((r) => r.kind === 'terms');
    const p = rows.find((r) => r.kind === 'privacy');
    return typeof t?.version === 'string' && typeof p?.version === 'string' ? { terms: t.version, privacy: p.version } : null;
  } catch {
    return null;
  }
}

export type AcceptResult = { ok: true } | { ok: false; stale: boolean; message: string };

/** Records an explicit acceptance of the versions the person was shown. The server refuses stale versions. */
export async function acceptLegal(client: LegalClient, args: { termsVersion: string; privacyVersion: string; source: 'signup' | 'gate' }): Promise<AcceptResult> {
  try {
    const { error } = await client.rpc('accept_legal', { p_terms_version: args.termsVersion, p_privacy_version: args.privacyVersion, p_source: args.source });
    if (!error) return { ok: true };
    const message = error.message ?? '';
    if (/stale_legal_version/.test(message)) return { ok: false, stale: true, message: 'The terms or privacy notice were updated. Please read and accept the latest version.' };
    if (isNetwork(message)) return { ok: false, stale: false, message: 'No connection. Please try again.' };
    return { ok: false, stale: false, message: 'Your agreement could not be saved. Please try again.' };
  } catch {
    return { ok: false, stale: false, message: 'No connection. Please try again.' };
  }
}
