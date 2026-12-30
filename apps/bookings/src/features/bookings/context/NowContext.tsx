import React, { createContext, useContext, useState, useEffect } from 'react';
import { consumeBootstrappedClock } from '@/api/scheduleBootstrap';
import { getTime } from '@/shared/lib/time';

interface NowContextType {
  currentTime: Date;
}

const NowContext = createContext<NowContextType>({ currentTime: new Date() });

export const NowProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentTime, setCurrentTime] = useState<Date>(new Date());

  useEffect(() => {
    let active = true;
    const tick = async () => {
      const time = await getTime();
      if (active) setCurrentTime(time);
    };
    const bootstrapped = consumeBootstrappedClock();
    if (bootstrapped) {
      void bootstrapped.then((time) => {
        if (!active) return;
        if (time) setCurrentTime(time);
        else void tick();
      });
    } else {
      void tick();
    }
    const interval = setInterval(() => void tick(), 1000 * 60); // Every minute
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  return <NowContext.Provider value={{ currentTime }}>{children}</NowContext.Provider>;
};

export const useNow = () => useContext(NowContext);
