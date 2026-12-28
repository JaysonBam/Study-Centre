import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';

export const listCourseChoices = () => apiResult(supabase.from('courses').select('id,name').order('name'));

export const listCourseNames = () => apiResult(supabase.from('courses').select('id, name'));

export const listCourses = () => apiResult(supabase.from('courses').select('*'));

export const deleteCourses = (id: readonly (string | number)[]) =>
  apiResult(supabase.from('courses').delete().in('id', id).select('id'));

type Course = { id: number; name: string; color_hex?: string | null };

export function updateCourse(course: Course, previous: Course) {
  const rename = course.name !== previous.name;
  const recolor = course.color_hex !== previous.color_hex;
  let query = supabase
    .from('courses')
    .update({
      ...(rename && { name: course.name }),
      ...(recolor && { color_hex: course.color_hex ?? null }),
    })
    .eq('id', course.id);
  if (rename) query = query.eq('name', previous.name);
  if (recolor)
    query =
      previous.color_hex == null ? query.is('color_hex', null) : query.eq('color_hex', previous.color_hex);
  return apiResult(query.select('id'));
}

export const createCourses = (records: Record<string, unknown>[]) =>
  apiResult(supabase.from('courses').insert(records).select('*'));
