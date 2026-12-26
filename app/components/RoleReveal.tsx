"use client";

import { EyeOff, Pause } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useT } from "../i18n/client";
import { cn } from "../utils";

const AUTO_HIDE_DURATION_MS = 5000;
// A player who taps once too often must not close what they just opened.
const CLOSE_DELAY_MS = 500;

/** A finger or mouse, by its pointer id, or a key, by its name. */
type Holder = number | string;

// --- Context ---
interface RoleRevealContextValue {
  isRevealed: boolean;
  isPaused: boolean;
  tapCount: number;
  close: () => void;
  handleTap: () => void;
  hold: (by: Holder) => void;
  letGo: (...by: Holder[]) => void;
}

const RoleRevealContext = createContext<RoleRevealContextValue | null>(null);

/** Every part of the card is drawn inside its Root. */
const useRoleReveal = () =>
  useContext(RoleRevealContext) as RoleRevealContextValue;

// --- Components ---

interface RootProps {
  children: React.ReactNode;
  onReveal?: () => void;
  onHide?: () => void;
}

/**
 * A card that shows after five quick taps and hides after five seconds of
 * viewing; holding it, with any finger or key, stops the clock. It hides too
 * when its screen is covered: whoever uncovers the screen may not be alone.
 */
function Root({ children, onReveal, onHide }: RootProps) {
  const [isRevealed, setIsRevealed] = useState(false);
  const [holders, setHolders] = useState<Holder[]>([]);
  const isPaused = holders.length > 0;
  const [taps, setTaps] = useState<number[]>([]);
  // The viewing time left of this reveal.
  const leftRef = useRef(AUTO_HIDE_DURATION_MS);
  const openedAtRef = useRef(0);

  const endReveal = useCallback(() => {
    setIsRevealed(false);
    setHolders([]);
    onHide?.();
  }, [onHide]);

  useEffect(() => {
    if (!isRevealed || isPaused) return;
    const start = Date.now();
    const timer = setTimeout(endReveal, leftRef.current);
    return () => {
      clearTimeout(timer);
      leftRef.current -= Date.now() - start;
    };
  }, [isRevealed, isPaused, endReveal]);

  // A covered screen keeps its state, but ends its effects.
  useEffect(
    () => () => {
      setIsRevealed(false);
      setHolders([]);
    },
    [],
  );

  const handleTap = () => {
    const now = Date.now();
    const newTaps = [...taps, now].filter((t) => now - t < 2000);

    if (newTaps.length >= 5) {
      leftRef.current = AUTO_HIDE_DURATION_MS;
      openedAtRef.current = now;
      setIsRevealed(true);
      setTaps([]);
      onReveal?.();
    } else {
      setTaps(newTaps);
    }
  };

  const tapCount = taps.length;

  return (
    <RoleRevealContext.Provider
      value={{
        isRevealed,
        isPaused,
        tapCount,
        close: () => {
          if (Date.now() - openedAtRef.current >= CLOSE_DELAY_MS) endReveal();
        },
        handleTap,
        // A held key repeats, but holds once.
        hold: (by) => setHolders((all) => [...all.filter((h) => h !== by), by]),
        letGo: (...by) =>
          setHolders((all) => all.filter((h) => !by.includes(h))),
      }}
    >
      <div className="relative w-full max-w-sm mx-auto">{children}</div>
    </RoleRevealContext.Provider>
  );
}

interface HiddenProps {
  children?: React.ReactNode;
  instruction?: string;
}

function Hidden({ children, instruction }: HiddenProps) {
  const { isRevealed, tapCount, handleTap } = useRoleReveal();
  const { t } = useT("common");

  return (
    !isRevealed && (
      <div className="flex flex-col items-center justify-center transition-all duration-200 ease-in-out">
        {children || (
          <>
            <div className="w-32 h-32 rounded-full bg-slate-800/50 flex items-center justify-center mb-6 border-4 border-slate-700/50">
              <EyeOff className="w-16 h-16 text-slate-500" />
            </div>
            <h2 className="text-3xl font-bold text-center text-slate-200 drop-shadow-lg mb-4">
              {t("roleReveal.hidden")}
            </h2>
          </>
        )}
        <button
          type="button"
          onClick={handleTap}
          className="flex flex-col items-center gap-3 px-6 py-4 bg-cyan-900/30 hover:bg-cyan-900/50 text-cyan-200 border border-cyan-800/50 rounded-xl font-bold transition-all cursor-pointer select-none touch-none focus:outline-none focus:ring-2 focus:ring-cyan-500/50"
        >
          <span className="text-lg">
            {instruction || t("roleReveal.instruction")}
          </span>
          {/* Tap progress indicator */}
          <div className="flex gap-2">
            {[...Array(5)].map((_, i) => (
              <div
                key={`tap-${
                  // biome-ignore lint/suspicious/noArrayIndexKey: false positive for static array
                  i
                }`}
                className={cn(
                  "w-3 h-3 rounded-full transition-all duration-150",
                  i < tapCount
                    ? "bg-cyan-400 scale-110"
                    : "bg-slate-600 scale-100",
                )}
              />
            ))}
          </div>
        </button>
        <p className="text-sm text-slate-500 mt-3">{t("roleReveal.warning")}</p>
      </div>
    )
  );
}

interface RevealedProps {
  children: React.ReactNode;
}

function Revealed({ children }: RevealedProps) {
  const { isRevealed } = useRoleReveal();

  return (
    isRevealed && (
      <div className="flex flex-col items-center w-full space-y-6 animate-in fade-in zoom-in-95 duration-200">
        {children}
      </div>
    )
  );
}

interface IconProps {
  children: React.ReactNode;
}

function Icon({ children }: IconProps) {
  return (
    <div data-testid="role-icon" className="relative">
      {children}
    </div>
  );
}

interface TitleProps {
  children: React.ReactNode;
  className?: string;
}

function Title({ children, className }: TitleProps) {
  return (
    <h2
      className={cn("text-4xl font-bold text-center drop-shadow-lg", className)}
    >
      {children}
    </h2>
  );
}

interface DescriptionProps {
  children: React.ReactNode;
}

function Description({ children }: DescriptionProps) {
  return (
    <p
      data-testid="role-description"
      className="text-slate-300 text-center max-w-xs text-lg font-medium"
    >
      {children}
    </p>
  );
}

function HideInstruction() {
  const { t } = useT("common");
  const { isPaused, hold, letGo } = useRoleReveal();
  const lift = (e: React.PointerEvent) => letGo(e.pointerId);

  return (
    <button
      type="button"
      onPointerDown={(e) => hold(e.pointerId)}
      onPointerUp={lift}
      onPointerCancel={lift}
      onPointerLeave={lift}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") hold(e.key);
      }}
      onKeyUp={(e) => letGo(e.key)}
      // The page never hears a key lift once the focus is elsewhere.
      onBlur={() => letGo("Enter", " ")}
      // A long press opens the browser's menu, which takes the finger away.
      onContextMenu={(e) => e.preventDefault()}
      className="relative overflow-hidden px-6 py-4 bg-cyan-900/30 hover:bg-cyan-900/50 text-cyan-200 border border-cyan-800/50 rounded-xl font-bold transition-all cursor-pointer select-none touch-none focus:outline-none focus:ring-2 focus:ring-cyan-500/50"
    >
      {/* Countdown progress bar */}
      <div
        className="absolute bottom-0 left-0 h-1 bg-cyan-400"
        style={{
          animation: `countdown-shrink ${AUTO_HIDE_DURATION_MS}ms linear forwards`,
          animationPlayState: isPaused ? "paused" : "running",
        }}
      />
      <style>{`
        @keyframes countdown-shrink {
          from { width: 100%; }
          to { width: 0%; }
        }
      `}</style>
      <span className="flex items-center gap-2">
        <Pause className="w-5 h-5" />
        {t("roleReveal.hideInstruction")}
      </span>
    </button>
  );
}

function CloseButton() {
  const { t } = useT("common");
  const { close } = useRoleReveal();

  return (
    <button
      type="button"
      onClick={close}
      className="px-6 py-3 bg-slate-700/50 hover:bg-slate-600/50 text-slate-200 border border-slate-600/50 rounded-xl font-medium transition-all cursor-pointer select-none focus:outline-none focus:ring-2 focus:ring-slate-500/50"
    >
      {t("roleReveal.close")}
    </button>
  );
}

interface OverlayProps {
  children: React.ReactNode;
}

function Overlay({ children }: OverlayProps) {
  const { isRevealed, close } = useRoleReveal();

  return (
    isRevealed && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 backdrop-blur-sm animate-in fade-in duration-300">
        <div
          className="absolute inset-0"
          onClick={close}
          aria-hidden="true"
          data-testid="dialog-backdrop"
        />
        <div className="relative w-full max-w-sm mx-4">{children}</div>
      </div>
    )
  );
}

export const RoleReveal = {
  Root,
  Hidden,
  Revealed,
  Icon,
  Title,
  Description,
  HideInstruction,
  CloseButton,
  Overlay,
};
