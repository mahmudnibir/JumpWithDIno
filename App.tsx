import React from 'react';
import ExerciseGame from './components/ExerciseGame';

const App: React.FC = () => {
  return (
    <div className="min-h-[100dvh] w-full flex flex-col bg-[#070b14] bg-[radial-gradient(ellipse_at_top,_rgba(245,158,11,0.09),transparent_55%)] text-slate-100 overflow-x-hidden">
      <header className="w-full border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              className="w-5 h-5 sm:w-6 sm:h-6 shrink-0 text-amber-400"
            >
              <path
                d="M4 19V8.5L12 4l8 4.5V19"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M8.5 19v-6.5h7V19"
                stroke="#38bdf8"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="font-press-start text-sm sm:text-base tracking-tight text-white whitespace-nowrap shrink-0">
              Pulse <span className="text-amber-400">Gate</span>
            </span>
          </div>
          <span className="text-xs sm:text-sm font-medium text-slate-400 truncate">
            Active Movement Arcade
          </span>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-7 flex flex-col justify-center">
        <ExerciseGame />
      </main>
    </div>
  );
};

export default App;