import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';

export const getTestingClock = () =>
  apiResult(supabase.from('settings').select('value').eq('key', 'testing_clock').maybeSingle());

export function saveSetting(key: string, value: object, original: unknown) {
  const table = supabase.from('settings');
  const write =
    original === undefined
      ? table.insert({ key, value })
      : table.update({ value }).eq('key', key).eq('value', JSON.stringify(original));
  return apiResult(write.select('key').single());
}

export const getScheduleSettings = () =>
  apiResult(supabase.from('settings').select('key, value').in('key', ['operation_hours', 'testing_clock']));

export const getOperationHours = () =>
  apiResult(supabase.from('settings').select('value').eq('key', 'operation_hours').maybeSingle());

export const getRequiredOperationHours = () =>
  apiResult(supabase.from('settings').select('value').eq('key', 'operation_hours').single());

export const getSaturdayHours = () =>
  apiResult(supabase.from('settings').select('value').eq('key', 'saturday_hours').single());

export const getRequiredTestingClock = () =>
  apiResult(supabase.from('settings').select('value').eq('key', 'testing_clock').single());
