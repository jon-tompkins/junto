import { PHASE_LABEL, PHASE_BLURB, type Phase } from '@/lib/technicals/phase';

export const PHASE_TEXT: Record<Phase, string> = {
  breaking_out: 'text-bull',
  running: 'text-bull',
  topping: 'text-amber-400',
  crabbing: 'text-parchment/60',
  bottoming: 'text-sky-400',
  rolling_over: 'text-orange-400',
  dropping: 'text-bear',
};

const PHASE_BORDER: Record<Phase, string> = {
  breaking_out: 'border-bull/60 bg-bull/10',
  running: 'border-bull/40',
  topping: 'border-amber-400/40',
  crabbing: 'border-parchment/20',
  bottoming: 'border-sky-400/40',
  rolling_over: 'border-orange-400/40',
  dropping: 'border-bear/40',
};

const ARROW: Record<Phase, string> = {
  breaking_out: '⇧',
  running: '↗',
  topping: '⌒',
  crabbing: '→',
  bottoming: '⌣',
  rolling_over: '↘',
  dropping: '↓',
};

export function PhaseChip({ phase, small = false }: { phase: Phase; small?: boolean }) {
  return (
    <span
      title={PHASE_BLURB[phase]}
      className={`inline-flex items-center gap-1 rounded border font-mono whitespace-nowrap ${PHASE_BORDER[phase]} ${PHASE_TEXT[phase]} ${small ? 'px-1 py-0 text-[10px]' : 'px-1.5 py-0.5 text-xs'}`}
    >
      <span aria-hidden>{ARROW[phase]}</span>
      {PHASE_LABEL[phase]}
    </span>
  );
}
