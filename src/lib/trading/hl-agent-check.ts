// Hyperliquid API-wallet ("agent") health: is the key we trade with still
// approved for the mandate's master wallet, and when does it expire?
// HL agents expire (validUntil) or get replaced silently; when that happens
// every order fails with "User or API Wallet 0x… does not exist."
import { privateKeyToAccount } from 'viem/accounts';

const INFO_URL = 'https://api.hyperliquid.xyz/info';
export const AGENT_EXPIRY_WARN_DAYS = 14;

export type HlAgentStatus = {
  /** Address derived from the stored private key (null if no/invalid key). */
  agent: string | null;
  /** HL confirms this agent is approved for the master wallet. */
  approved: boolean;
  /** ms epoch, when HL lists one for this agent. */
  validUntil: number | null;
  name: string | null;
  /** Network/parse problem — status unknown, don't alarm on it. */
  error?: string;
};

async function info(body: unknown): Promise<any> {
  const res = await fetch(INFO_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`HL info ${res.status}`);
  return res.json();
}

export function agentAddressFromKey(privateKey: string): string | null {
  try {
    const pk = (privateKey.startsWith('0x') ? privateKey : `0x${privateKey}`) as `0x${string}`;
    return privateKeyToAccount(pk).address;
  } catch {
    return null;
  }
}

/** Never throws. */
export async function checkHlAgent(master: string, agentPrivateKey: string | null): Promise<HlAgentStatus> {
  const agent = agentPrivateKey ? agentAddressFromKey(agentPrivateKey) : null;
  if (!agent) return { agent: null, approved: false, validUntil: null, name: null, error: agentPrivateKey ? 'invalid private key' : undefined };
  try {
    const [role, extras] = await Promise.all([
      info({ type: 'userRole', user: agent }),
      info({ type: 'extraAgents', user: master }).catch(() => []),
    ]);
    const approved = role?.role === 'agent' && String(role?.data?.user || '').toLowerCase() === master.toLowerCase();
    const row = Array.isArray(extras) ? extras.find((x: any) => String(x?.address || '').toLowerCase() === agent.toLowerCase()) : null;
    return {
      agent,
      approved,
      validUntil: row?.validUntil != null ? Number(row.validUntil) : null,
      name: row?.name ?? null,
    };
  } catch (e: any) {
    return { agent, approved: false, validUntil: null, name: null, error: String(e?.message || e) };
  }
}

/** True for the HL error that means our agent key is gone (expired/replaced/revoked). */
export function isMissingAgentError(msg: string | null | undefined): boolean {
  return /API Wallet 0x[0-9a-fA-F]+ does not exist/i.test(String(msg || ''));
}

export function daysLeft(validUntil: number | null, now = Date.now()): number | null {
  return validUntil == null ? null : Math.floor((validUntil - now) / 86_400_000);
}

export const AGENT_FIX_STEPS =
  'Fix: app.hyperliquid.xyz → More → API → generate + authorize a new API wallet (longest validity), then paste its private key into the mandate\'s Settings → Edit → "Replace agent key" on myjunto.';
