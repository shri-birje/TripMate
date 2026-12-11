/** A fake-backend route handler for the planning features. Return null to let the next handler (or the default fake) answer. */
export type PlanFakeHandler = (
  state: PlanFakeContext,
  url: URL,
  method: string,
  body: any,
) => Promise<{ status: number; data: unknown } | null> | { status: number; data: unknown } | null;

/** What a handler can see: the shared fake backend object (its `plan` bag is yours to use for state) and the signed-in user. */
export interface PlanFakeContext {
  backend: { trips: Record<string, any>[]; plan?: Record<string, any> } & Record<string, any>;
  userId: string;
}
