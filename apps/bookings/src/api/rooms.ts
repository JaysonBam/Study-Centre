import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';

export const listRooms = () => apiResult(supabase.from('rooms').select('*'));

export const listBookableRooms = () =>
  apiResult(
    supabase
      .from('rooms')
      .select('id,name,borrowable_items,is_available,dynamic_labels,max_people,min_people')
      .order('name'),
  );

export const listRoomMaintenance = () =>
  apiResult(supabase.from('rooms').select('id, name, dynamic_labels').order('name'));

export const listRoomNames = () => apiResult(supabase.from('rooms').select('id, name'));

// Match edited fields so a concurrent change on another desk cannot be overwritten.
export function writeRoom(id: number, expected: Record<string, unknown>, changes?: Record<string, unknown>) {
  let query = (changes ? supabase.from('rooms').update(changes) : supabase.from('rooms').delete()).eq(
    'id',
    id,
  );
  for (const [key, value] of Object.entries(expected)) {
    if (value == null) query = query.is(key, null);
    else if (Array.isArray(value))
      query = query.eq(key, '{' + value.map((item) => JSON.stringify(item)).join(',') + '}');
    else query = query.eq(key, value);
  }
  return apiResult(query.select('id').single());
}

export const createRooms = (records: Record<string, unknown> | Record<string, unknown>[]) =>
  apiResult(supabase.from('rooms').insert(records).select('*'));
