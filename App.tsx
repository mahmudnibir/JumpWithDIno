import React from 'react';
import ExerciseGame from './components/ExerciseGame';

const App: React.FC = () => {
  return (
    <div className="min-h-[100dvh] w-full flex flex-col bg-game-bg text-game-text overflow-x-hidden">
      <header className="w-full border-b border-stone-200/80 bg-white/80 backdrop-blur-sm">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-4">
          <span className="font-press-start text-sm sm:text-base tracking-tight text-stone-800 whitespace-nowrap shrink-0">
            Pulse Gate
          </span>
          <span className="text-xs sm:text-sm font-medium text-stone-500 truncate">
            Active Movement Arcade
          </span>
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 py-4 sm:py-8 flex flex-col justify-center">
        <ExerciseGame />
      </main>
    </div>
  );
};

export default App;