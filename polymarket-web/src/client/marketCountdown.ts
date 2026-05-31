export interface MarketCountdown {
  label: string;
  secondsLeft: number | null;
  urgent: boolean;
  done: boolean;
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function formatSeconds(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatMarketCountdown(endDate: string | undefined, nowMs = Date.now()): MarketCountdown {
  if (!endDate) {
    return {
      label: "--:--",
      secondsLeft: null,
      urgent: false,
      done: false
    };
  }

  const endMs = Date.parse(endDate);
  if (!Number.isFinite(endMs)) {
    return {
      label: "--:--",
      secondsLeft: null,
      urgent: false,
      done: false
    };
  }

  const secondsLeft = Math.max(0, Math.ceil((endMs - nowMs) / 1000));

  return {
    label: formatSeconds(secondsLeft),
    secondsLeft,
    urgent: secondsLeft <= 30,
    done: secondsLeft === 0
  };
}
