const channel = new BroadcastChannel("lifekit-run-updates");

export function notifyRunChange() {
  channel.postMessage("changed");
}

export function subscribeRunChanges(refresh: () => void) {
  const receive = () => refresh();
  channel.addEventListener("message", receive);
  window.addEventListener("focus", receive);
  return () => {
    channel.removeEventListener("message", receive);
    window.removeEventListener("focus", receive);
  };
}
