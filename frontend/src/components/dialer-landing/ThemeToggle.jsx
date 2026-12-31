import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';
import { cn } from '../../lib/utils';

/** Day / Dark toggle. Theme preference is persisted by ThemeContext under localStorage key "theme". */
export default function ThemeToggle({ className }) {
  const { isDarkMode, toggleTheme } = useTheme();
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDarkMode ? 'Switch to day mode' : 'Switch to dark mode'}
      className={cn(
        'inline-flex h-10 w-10 items-center justify-center rounded-xl border transition-colors',
        'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
        'dark:border-white/10 dark:bg-[#111114] dark:text-slate-200 dark:hover:bg-white/5',
        className
      )}
    >
      {isDarkMode ? <Sun className="h-[18px] w-[18px]" aria-hidden /> : <Moon className="h-[18px] w-[18px]" aria-hidden />}
    </button>
  );
}
