import { supabase } from './_internal/supabase';
import { apiResult } from './_internal/result';

export const listCourseChoices = () =>
  apiResult(supabase.from('courses').select('id,name,color_hex').order('name'));

export const listCourseNames = () => apiResult(supabase.from('courses').select('id, name'));

export const listCourses = () => apiResult(supabase.from('courses').select('*'));

type Course = { id: number; name: string; color_hex?: string | null };

export function writeCourse(previous: Course, course?: Course) {
  const rename = !course || course.name !== previous.name;
  const recolor = !course || course.color_hex !== previous.color_hex;
  const table = supabase.from('courses');
  const mutation = course
    ? table.update({
        ...(rename && { name: course.name }),
        ...(recolor && { color_hex: course.color_hex ?? null }),
      })
    : table.delete();
  let query = mutation.eq('id', previous.id);
  if (rename) query = query.eq('name', previous.name);
  if (recolor)
    query =
      previous.color_hex == null ? query.is('color_hex', null) : query.eq('color_hex', previous.color_hex);
  return apiResult(query.select('id'));
}

export const createCourses = (records: Record<string, unknown>[]) =>
  apiResult(supabase.from('courses').insert(records).select('*'));
