export type MemoWindowState = { expanded: boolean; pinned: boolean };
export type CloseBehavior = "quit" | "tray";

declare global {
  interface Window {
    lifeKitDesktop?: {
      copyText(value: string): Promise<void>;
      saveBackup(): Promise<{ path: string } | null>;
      restoreBackup(): Promise<{ path: string } | null>;
      getCloseBehavior(): Promise<CloseBehavior>;
      setCloseBehavior(behavior: CloseBehavior): Promise<CloseBehavior>;
      openMemo(runId: string): Promise<void>;
      memoState(): Promise<MemoWindowState>;
      expandMemo(expanded: boolean): Promise<MemoWindowState>;
      pinMemo(pinned: boolean): Promise<MemoWindowState>;
      showMain(): Promise<MemoWindowState>;
      closeMemo(): void;
      onOpenRun(callback: (runId: string) => void): () => void;
    };
  }
}
