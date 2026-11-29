import { useEffect, useState } from "react";

const localDate = (date: Date) => date.toLocaleDateString("sv-SE");

export function useToday() {
  const [today, setToday] = useState(() => localDate(new Date()));

  useEffect(() => {
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(localDate(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(update, midnight.getTime() - now.getTime());
    }
    update();
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, []);

  return today;
}

export function dateLabel(date: string, includeYear = false) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("ko-KR", {
    year: includeYear ? "numeric" : undefined,
    month: "long",
    day: "numeric",
  });
}
