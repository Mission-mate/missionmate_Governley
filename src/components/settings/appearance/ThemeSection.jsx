import React from 'react';
import { Monitor } from 'lucide-react';

// "System" follows the light/dark mode chosen from the header toolbar.
// More wallpaper themes will be added here later.
const THEMES = [{ id: 'system', label: 'System', icon: Monitor }];

function SystemPreview() {
  return (
    <div className="flex h-28 rounded-lg overflow-hidden">
      {/* Light half */}
      <div className="flex-1 flex gap-1.5 p-2 bg-gray-100">
        <div className="w-4 rounded bg-white border border-gray-200" />
        <div className="flex-1 rounded bg-white border border-gray-200" />
      </div>
      {/* Dark half */}
      <div className="flex-1 flex gap-1.5 p-2 bg-slate-900">
        <div className="w-4 rounded bg-slate-800" />
        <div className="flex-1 rounded bg-slate-800 flex items-center justify-center">
          <div className="w-7 h-2 rounded-full bg-blue-600" />
        </div>
      </div>
    </div>
  );
}

export default function ThemeSection() {
  const selected = 'system';

  return (
    <section>
      <h2 className="text-xl font-bold text-foreground mb-1">Theme</h2>
      <p className="text-sm text-muted-foreground mb-4">
        Select a theme to personalize your platform's appearance
      </p>

      <div className="flex flex-wrap gap-4">
        {THEMES.map(({ id, label, icon: Icon }) => (
          <div
            key={id}
            aria-pressed={selected === id}
            className={
              'w-60 rounded-xl border-2 bg-card p-3 ' +
              (selected === id ? 'border-primary' : 'border-border')
            }
          >
            <SystemPreview />
            <div className="flex items-center justify-center gap-1.5 mt-3 text-sm font-medium text-foreground">
              <Icon className="w-4 h-4" />
              {label}
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground mt-3">
        Switch between light and dark mode from the header toolbar.
      </p>
    </section>
  );
}
