// Playbook changes the trader suggests in chat. A suggestion is only text until
// the owner taps Approve: nothing here touches risk caps, orders or positions.
import { getSupabase } from '@/lib/db/client';
import { audit } from '../live-guard-store';

export const MAX_PLAYBOOK_CHARS = 6000;

/** Split into sentences/lines so a change can be shown as what left and what came in. */
export function sentences(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+(?=[A-Z\[("])/).map((s) => s.trim()).filter(Boolean);
}

/** Computed from the two texts, so a rule the model quietly dropped still shows up. */
export function diffPlaybook(before: string, after: string): { removed: string[]; added: string[] } {
  const a = sentences(before), b = sentences(after);
  return { removed: a.filter((s) => !b.includes(s)), added: b.filter((s) => !a.includes(s)) };
}

export interface PlaybookProposal {
  id: string; mandate_id: string; user_id: string; summary: string;
  old_guidelines: string; new_guidelines: string; status: 'pending' | 'applied' | 'skipped' | 'stale';
}

export async function createProposal(p: Pick<PlaybookProposal, 'mandate_id' | 'user_id' | 'summary' | 'old_guidelines' | 'new_guidelines'>): Promise<string> {
  const { data, error } = await getSupabase().from('trader_playbook_proposals').insert(p).select('id').single();
  if (error) throw new Error(`could not save the proposal: ${error.message}`);
  return data.id as string;
}

/** Approve or skip. `userId` must come from the person who tapped, never from the chat. */
export async function decideProposal(id: string, approve: boolean, userId: string): Promise<string> {
  const sb = getSupabase();
  const { data: p, error } = await sb.from('trader_playbook_proposals').select('*').eq('id', id).maybeSingle();
  if (error) return 'Could not load that proposal. Nothing changed.';
  if (!p || p.user_id !== userId) return 'Only the owner of this strategy can decide that.';
  if (p.status !== 'pending') return `Already decided (${p.status}).`;

  // Claim it first so a double tap can't decide twice.
  const settle = async (status: PlaybookProposal['status']) => {
    const { data, error: e } = await sb.from('trader_playbook_proposals')
      .update({ status, decided_at: new Date().toISOString() }).eq('id', id).eq('status', 'pending').select('id');
    if (e) throw new Error(e.message);
    return !!data?.length;
  };
  if (!approve) return (await settle('skipped')) ? 'Skipped. The playbook is unchanged.' : 'Already decided.';

  const { data: m, error: mErr } = await sb.from('trading_mandates').select('id, name, user_id, guidelines').eq('id', p.mandate_id).maybeSingle();
  if (mErr || !m) return 'Could not load the strategy. Nothing changed.';
  if (m.user_id !== userId) return 'Only the owner of this strategy can decide that.';
  if ((m.guidelines || '') !== p.old_guidelines) {
    await settle('stale');
    return 'The playbook was edited after this was suggested, so I did not apply it. Ask me again and I will redo it against the current version.';
  }
  if (!(await settle('applied'))) return 'Already decided.';
  try {
    // The audit row holds the old text, so write it before the change lands.
    await audit({ action: 'playbook_change', actorUserId: userId, mandateId: m.id, targetUserId: userId, detail: { proposal_id: id, summary: p.summary, old: p.old_guidelines, new: p.new_guidelines } });
    const { error: uErr } = await sb.from('trading_mandates').update({ guidelines: p.new_guidelines }).eq('id', m.id);
    if (uErr) throw new Error(uErr.message);
  } catch (err) {
    console.error('[trader playbook]', err);
    await sb.from('trader_playbook_proposals').update({ status: 'pending', decided_at: null }).eq('id', id);
    return 'Saving the change failed. The playbook is unchanged; you can tap again.';
  }
  return `Done. ${m.name} trades on the updated playbook from its next run.`;
}
