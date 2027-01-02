import React from 'react';
import ExerciseGame from './components/ExerciseGame';

const App: React.FC = () => {
  return (
    <div className="arcade-shell relative isolate min-h-[100dvh] overflow-hidden bg-[#070b14] text-slate-100">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="absolute -top-64 left-1/2 h-[34rem] w-[52rem] -translate-x-1/2 rounded-full bg-cyan-400/[0.07] blur-[110px]" />
        <div className="absolute -right-48 top-[38%] h-80 w-80 rounded-full bg-amber-400/[0.035] blur-[100px]" />
        <div className="absolute inset-0 opacity-[0.13] [background-image:linear-gradient(rgba(148,163,184,.12)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,.12)_1px,transparent_1px)] [background-size:52px_52px] [mask-image:linear-gradient(to_bottom,black,transparent_75%)]" />
      </div>

      <header className="sticky top-0 z-30 border-b border-white/[0.07] bg-[#070b14]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-4 px-4 sm:h-[68px] sm:px-6 lg:px-8">
          <a href="./" aria-label="Pulse Gate home" className="group flex min-w-0 items-center gap-3">
            <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-cyan-300/20 bg-cyan-300/[0.08] text-cyan-300 shadow-[0_0_24px_rgba(34,211,238,.08)] transition-all duration-200 group-hover:border-cyan-300/40 group-hover:bg-cyan-300/[0.13] group-hover:shadow-[0_0_28px_rgba(34,211,238,.16)]">
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-5 w-5">
                <path d="M4 13.5h4l2.1-7 3.2 11 2.1-6H20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-amber-300 ring-2 ring-[#070b14]" />
            </span>
            <span className="min-w-0">
              <span className="block font-press-start text-[10px] tracking-tight text-white sm:text-xs">PULSE <span className="text-cyan-300">GATE</span></span>
              <span className="mt-1 hidden text-[9px] font-semibold uppercase tracking-[.22em] text-slate-500 sm:block">Move · Dodge · Survive</span>
            </span>
          </a>

          <div className="flex items-center gap-2 rounded-full border border-emerald-400/15 bg-emerald-400/[0.06] px-3 py-1.5">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-[.13em] text-emerald-300">Local play</span>
          </div>
        </div>
      </header>

      <main className="relative mx-auto w-full max-w-[1440px] px-3 pb-8 pt-4 sm:px-6 sm:pt-6 lg:px-8">
        <ExerciseGame />
      </main>

      <footer className="mx-auto flex w-full max-w-[1440px] flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-4 py-4 text-[10px] font-medium tracking-wide text-slate-600 sm:px-6 lg:px-8">
        <span>YOUR MOVEMENT. YOUR CONTROLLER.</span>
        <span>Camera processing stays on your device.</span>
      </footer>
    </div>
  );
};

export default App;
