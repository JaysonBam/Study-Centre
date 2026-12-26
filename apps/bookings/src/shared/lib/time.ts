import { saveTestingClock } from '@/api/settings';
import { getCoalescedTestingClock, clearReadCache, resolveTestingClockDate } from '@/api/readCache';
export type TestingClock = {
  enabled: boolean;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:MM
};

export async function getTestingClock(): Promise<TestingClock | null> {
  try {
    return await getCoalescedTestingClock();
  } catch (err) {
    console.warn(err);
    return null;
  }
}

export async function setTestingClock(payload: TestingClock) {
  await saveTestingClock({ key: 'testing_clock', value: payload });
  clearReadCache();
}

export async function getTime(): Promise<Date> {
  const tc = await getTestingClock();
  try {
    return resolveTestingClockDate(tc);
  } catch (err) {
    console.warn('failed to parse testing clock', err);
    return new Date();
  }
}

export default {
  getTime,
  getTestingClock,
  setTestingClock,
};
