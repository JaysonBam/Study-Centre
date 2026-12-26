import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import timeLib from '@/shared/lib/time';
interface NowContextType {
  currentTime: Date;
}

const NowContext = createContext<NowContextType>({ currentTime: new Date() });

export const NowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentTime, setCurrentTime] = useState<Date>(() => new Date());

  useEffect(() => {
    let active = true;
    const tick = async () => {
      const time = await timeLib.getTime();
      if (!active) return;
      setCurrentTime((prev) => {
        if (Math.floor(prev.getTime() / 60_000) === Math.floor(time.getTime() / 60_000)) {
          return prev;
        }
        return time;
      });
    };
    void tick(); // initial
    const interval = setInterval(() => void tick(), 1000 * 60); // Every minute
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const value = useMemo(() => ({ currentTime }), [currentTime]);

  return <NowContext.Provider value={value}>{children}</NowContext.Provider>;
};

export const useNow = () => useContext(NowContext);
