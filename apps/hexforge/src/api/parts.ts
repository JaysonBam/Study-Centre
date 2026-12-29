import type { Part } from '@/api/projectTypes';
import { supabase } from './_internal/supabase';

export const createPartRecord = (projectId: string, part: Part) =>
  supabase.from('parts').insert([{ ...part, projectId }]);

export const createPartRecords = (parts: Array<Part & { projectId: string }>) =>
  supabase.from('parts').insert(parts);

export const updatePartRecord = async (partId: string, updates: Partial<Part>) => {
  const result = await supabase.from('parts').update(updates).eq('id', partId).select('id');
  if (!result.error && (result.data?.length !== 1 || result.data[0].id !== partId))
    return { error: { message: 'Part update was not confirmed. Reload the project.' } };
  return result;
};

export const deletePartRecord = (partId: string) =>
  supabase.from('parts').delete().eq('id', partId).select('id').single();

export const transitionPartRecord = (args: {
  projectId: string;
  partId: string;
  action: string;
  technicianName: string;
  machineName?: string;
  reason?: string;
}) =>
  supabase.rpc('transition_part_status', {
    p_project_id: args.projectId,
    p_part_id: args.partId,
    p_action: args.action,
    p_technician_name: args.technicianName,
    p_machine_name: args.machineName ?? null,
    p_reason: args.reason ?? null,
  });
