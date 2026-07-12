import { useState, useEffect, useCallback } from 'react';
import { doc, onSnapshot, runTransaction } from 'firebase/firestore';
import { db } from '../firebase';
import type { StreakData } from '../types';

export interface DailyStats {
  date: string;
  tasksCompleted: number;
  pomodorosCompleted: number;
  goalsCompleted: number;
}

function getLocalDateString(d: Date = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const emptyStats = (date: string): DailyStats => ({
  date,
  tasksCompleted: 0,
  pomodorosCompleted: 0,
  goalsCompleted: 0,
});

/**
 * Global, cross-device engagement streak — replaces the old localStorage-only,
 * Goals-only streak that used to live inside DailyGoalsPanel.tsx. Advances on
 * ANY of: a task completed, a Pomodoro work session finished, or a goal
 * completed — once per calendar day.
 */
export function useDailyStreak(userId: string | undefined) {
  const [streak, setStreak] = useState<StreakData>({ current: 0, best: 0, lastDate: '' });
  const [dailyStats, setDailyStats] = useState<DailyStats>(emptyStats(getLocalDateString()));
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!userId) {
      setLoading(false);
      return;
    }

    // One-time migration for existing users: if Firestore has no streak yet
    // but a legacy localStorage streak from the old DailyGoalsPanel-only
    // implementation exists, seed Firestore from it instead of resetting
    // everyone's progress to zero.
    const migrateIfNeeded = async () => {
      const userRef = doc(db, 'users', userId);
      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(userRef);
          const data = snap.data();
          if (!data?.streak) {
            const legacy = localStorage.getItem(`streak_${userId}`);
            if (legacy) {
              try {
                const parsed = JSON.parse(legacy) as StreakData;
                tx.set(userRef, { streak: parsed }, { merge: true });
              } catch {
                // Malformed legacy value — ignore, start fresh.
              }
            }
          }
        });
      } catch (err) {
        console.error('[useDailyStreak] migration failed:', err);
      }
    };
    migrateIfNeeded();

    const unsubscribe = onSnapshot(
      doc(db, 'users', userId),
      (snap) => {
        const data = snap.data();
        const todayStr = getLocalDateString();
        setStreak(data?.streak || { current: 0, best: 0, lastDate: '' });
        const stats = data?.dailyStats as DailyStats | undefined;
        setDailyStats(stats && stats.date === todayStr ? stats : emptyStats(todayStr));
        setLoading(false);
      },
      (err) => {
        console.error('[useDailyStreak] listener failed:', err);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [userId]);

  const recordActivity = useCallback(
    async (type: 'task' | 'pomodoro' | 'goal') => {
      if (!userId) return;
      const userRef = doc(db, 'users', userId);
      const todayStr = getLocalDateString();

      try {
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(userRef);
          const data = snap.data() || {};

          const existingStats: DailyStats =
            data.dailyStats && data.dailyStats.date === todayStr ? data.dailyStats : emptyStats(todayStr);
          const nextStats: DailyStats = {
            ...existingStats,
            tasksCompleted: existingStats.tasksCompleted + (type === 'task' ? 1 : 0),
            pomodorosCompleted: existingStats.pomodorosCompleted + (type === 'pomodoro' ? 1 : 0),
            goalsCompleted: existingStats.goalsCompleted + (type === 'goal' ? 1 : 0),
          };

          const existingStreak: StreakData = data.streak || { current: 0, best: 0, lastDate: '' };
          let nextStreak = existingStreak;
          if (existingStreak.lastDate !== todayStr) {
            const yesterdayStr = getLocalDateString(new Date(Date.now() - 86400000));
            const continued = existingStreak.lastDate === yesterdayStr;
            const nextCurrent = continued ? existingStreak.current + 1 : 1;
            nextStreak = {
              current: nextCurrent,
              best: Math.max(existingStreak.best, nextCurrent),
              lastDate: todayStr,
            };
          }

          tx.set(userRef, { dailyStats: nextStats, streak: nextStreak }, { merge: true });
        });
      } catch (err) {
        console.error('[useDailyStreak] recordActivity failed:', err);
      }
    },
    [userId]
  );

  return { streak, dailyStats, loading, recordActivity };
}
