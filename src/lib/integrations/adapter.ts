/**
 * The contract a practice-management-system adapter must satisfy.
 *
 * ClinicMate does not replace a practice management system: it reads from one. An adapter's only
 * job is to turn that system's records into this shape. Everything afterwards — matching, linking,
 * the review queue, consent — is the same code a CSV import uses, so no adapter can invent a patient
 * or overwrite what staff have entered.
 *
 * NO REAL VENDOR IS IMPLEMENTED. `mock_pms` produces synthetic records so the whole path can be
 * exercised end to end. Writing back to a practice management system is deliberately out of scope.
 */
export const INTEGRATION_PROVIDERS = ["mock_pms"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = {
  mock_pms: "Example system (synthetic data, for testing)",
};

/** One patient as the external system holds them. Only administrative details: never clinical data. */
export interface ExternalPatient {
  externalId: string;
  firstName?: string | null;
  lastName?: string | null;
  dateOfBirth?: string | null;      // YYYY-MM-DD
  mobile?: string | null;
  phone?: string | null;
  email?: string | null;
  updatedAt?: string | null;        // ISO, used to fetch only what changed
}

export interface AdapterContext {
  /** Decrypted credentials. They never leave the server and are never logged. */
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
}

export interface PmsAdapter {
  provider: IntegrationProvider;
  /** Can we reach the system with these credentials? Returns a human-readable reason when not. */
  testConnection(ctx: AdapterContext): Promise<{ ok: boolean; message: string }>;
  /** Patients changed since `since` (everything, when it is null). At most `limit`. */
  listPatients(ctx: AdapterContext, since: string | null, limit: number): Promise<ExternalPatient[]>;
}

export class AdapterError extends Error {
  constructor(message: string, public readonly retryable = false) {
    super(message);
    this.name = "AdapterError";
  }
}

const MOCK_NAMES: [string, string][] = [
  ["Avery", "Sinclair"], ["Noor", "Haddad"], ["Tomas", "Bergstrom"], ["Priya", "Raman"],
  ["Elliot", "Okafor"], ["Hana", "Yamamoto"], ["Rowan", "Fitzgerald"], ["Mira", "Kowalski"],
];

/**
 * A synthetic practice management system. It returns a stable, obviously fake set of patients
 * (example.invalid addresses, 07700 900xxx numbers reserved for fiction) so a sync can be tried
 * without touching anyone's real data.
 */
export const mockPmsAdapter: PmsAdapter = {
  provider: "mock_pms",
  async testConnection(ctx) {
    if (!ctx.credentials.apiKey) return { ok: false, message: "No API key was saved for this system" };
    if (ctx.credentials.apiKey === "wrong") return { ok: false, message: "That API key was refused" };
    return { ok: true, message: "Connected to the example system (synthetic data)" };
  },
  async listPatients(_ctx, since, limit) {
    const count = Math.min(limit, since ? 3 : MOCK_NAMES.length);
    return MOCK_NAMES.slice(0, count).map(([firstName, lastName], i) => ({
      externalId: `MOCK-${String(i + 1).padStart(4, "0")}`,
      firstName,
      lastName,
      dateOfBirth: `19${70 + i}-0${(i % 9) + 1}-1${i % 9}`,
      mobile: `07700 9001${String(i).padStart(2, "0")}`,
      phone: null,
      email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@example.invalid`,
      updatedAt: new Date(Date.now() - i * 3600_000).toISOString(),
    }));
  },
};

export function getAdapter(provider: string): PmsAdapter {
  if (provider === "mock_pms") return mockPmsAdapter;
  throw new AdapterError(`No adapter is implemented for ${provider}`);
}
