/**
 * Exact matching of the address a browser or the system sends the person back to.
 *
 * Both Continue with Google and password recovery use this, so neither can accept the other's address: the scheme, host and path
 * must equal the redirect that was requested. Only the query and the fragment may differ (they carry the one-time code or an error).
 * Nothing here logs or returns the address itself.
 */
export interface AddressParts {
  scheme: string;
  host: string;
  path: string;
  query: string;
  fragment: string;
}

const ADDRESS = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i;

/** Splits an address into the parts that must match exactly. Returns null for anything that is not `scheme://host/path...`. */
export function splitAddress(value: string): AddressParts | null {
  const m = ADDRESS.exec(value);
  if (!m) return null;
  return {
    scheme: (m[1] ?? '').toLowerCase(),
    host: (m[2] ?? '').toLowerCase(),
    path: m[3] ?? '',
    query: m[4] ?? '',
    fragment: m[5] ?? '',
  };
}

/** True only when `returned` has exactly the scheme, host and path of `expected`. */
export function sameDestination(expected: AddressParts, returned: AddressParts): boolean {
  return returned.scheme === expected.scheme && returned.host === expected.host && returned.path === expected.path;
}

/** The query and fragment parameters of an address, merged (Supabase may put an error in either). */
export function addressParams(parts: AddressParts): URLSearchParams {
  return new URLSearchParams([parts.query, parts.fragment].filter(Boolean).join('&'));
}
