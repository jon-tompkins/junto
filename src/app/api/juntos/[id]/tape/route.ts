import { NextRequest, NextResponse } from 'next/server';
import { getSupabase } from '@/lib/db/client';
import { juntoTape } from '@/lib/technicals/group-tape-load';

/** Members' sector leans next to the trend phase of each sector. Same visibility as GET /api/juntos/[id]. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { data: junto } = await getSupabase().from('juntos').select('id, name, is_public').eq('id', id).maybeSingle();
    if (!junto) return NextResponse.json({ error: 'Junto not found' }, { status: 404 });
    const tape = await juntoTape(junto.id, junto.name);
    return NextResponse.json(tape, {
      headers: { 'Cache-Control': junto.is_public ? 'public, s-maxage=1800, stale-while-revalidate=3600' : 'private, no-store' },
    });
  } catch (error) {
    console.error('[GET /api/juntos/[id]/tape]', error);
    return NextResponse.json({ error: 'Failed to load the tape' }, { status: 500 });
  }
}
